'use strict';
// R2544.217 SPARTACUS STRATEJİSİ — Tek Ana Beyin & Birleşik Strateji (kullanıcı 01.12 21:40).
// Adli otopsi bulgularını (01.12 163 CANLI işlem −47,03 $) doğrudan kökünden çözer:
//   1. Gizli piyasa kayması (119 işlemde −16,58 $; avgPrice=0 → eski fiyattan yanlış stop/kâr hesabı) -> gerçek dolum doğrulaması + SMART_LIMIT (maker) + likidite/spread kalkanı (<= 8 bps, >= 15M $ hacim).
//   2. Taker ücreti + ince 10 sn gürültüsü (−22,71 $ ücret; toplam sürtünme −0,28 $/işlem) -> 5m/15m yapısal kurulumlar (stop >= %0,55, hedef >= 2R; 10 sn gürültüsü yok).
//   3. Parçalanmış adalar -> 9TF SMC (engine.js) + Fibo (fibo-zones.js) + Grafik Okuma (chart-readout.js) + Mikroyapı + 24s Likidasyon + Goxel 9-Ekran + Ücretsiz Kurul + Temizlenmiş GitHub Bilgi + Kalıcı Birleşik Otopsi Beyni + JEV Son Karar TEK makinede birleşir.
//   4. Çift yönlü (LONG + SHORT), kullanıcının kendi marj ve kaldıracı (sabit kural 1-2; tasfiye her zaman stoptan sonra), zorunlu 60 sn kesmesi yok: başa baş + iz süren stop + JEV HOLD/TIGHTEN/PARTIAL_TP/EXIT_NOW.
//   5. TEST = CANLI (aynı kod yolu); TEST ve CANLI anahtarları varsayılan KAPALI (karar kullanıcıda).
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const engine = require('./engine'), chartReadoutLib = require('./chart-readout'), fiboLib = require('./fibo-zones'), paCore = require('./pa-core');
const { safeLeverage, filtersOf } = require('./anlik-yurutucu');
const top3Lib = require('./top3-hunter');

const SPARTACUS_VERSION = 'R2544.226-SPARTACUS';
const EV_WIN_R = 1.25;
const JEV_EDGE_VERSION = 2;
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
  entryMode: 'SMART_LIMIT', // SMART_LIMIT (8bps kayma korumalı limit) veya MARKET
  maxSpreadBps: 8,
  minQuoteVolume: 15e6,
  minStopPct: 0.0055,
  maxStopPct: 0.026,
  minRR: 2.0,
  minLiqRoomR: 1.5,
  evMinR: 0.05,
  jevConfMin: 0.04,
  jevEdgeVersion: JEV_EDGE_VERSION,
  maxDriftBps: 25,
  scanEverySec: 30,
  manageEverySec: 15,
  cooldownMin: 15
};
const TRAIL = { beAtR: 0.90, beFeeBuf: 0.0022, beSlFrac: 0.12, autoPartialAtR: 1.20, trailStartR: 1.50, trailGapR: 0.50, tightAtR: 2.20, tightGapR: 0.35, jevTightGapR: 0.50, jevTightMinR: 0.55, jevTightMinPct: 0.0035, minStepR: 0.15, curRoomPct: 0.0006, moveCoolMs: 3000, partialFrac: 0.40 };
const SETUP_TYPES = ['BREAK_RETEST_15M', 'SWEEP_RECLAIM', 'FIBO_OB_SFP_CONFLUENCE'];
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
  const savedConfMin = c.jevConfMin == null ? null : finite(c.jevConfMin);
  // R2544.223 persisted its old default even when the user only saved panel sizing.
  const confMin = c.jevEdgeVersion !== JEV_EDGE_VERSION && savedConfMin === 0.38 ? null : savedConfMin;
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
    maxStopPct: clamp(finite(c.maxStopPct) ?? DEFAULT_CFG.maxStopPct, 0.01, 0.04),
    minRR: clamp(finite(c.minRR) ?? DEFAULT_CFG.minRR, 1.5, 5),
    minLiqRoomR: clamp(finite(c.minLiqRoomR) ?? DEFAULT_CFG.minLiqRoomR, 1.0, 4.0),
    evMinR: clamp(finite(c.evMinR) ?? DEFAULT_CFG.evMinR, 0, 0.4),
    jevConfMin: clamp(confMin ?? DEFAULT_CFG.jevConfMin, DEFAULT_CFG.jevConfMin, 0.8),
    jevEdgeVersion: JEV_EDGE_VERSION,
    maxDriftBps: clamp(finite(c.maxDriftBps) ?? DEFAULT_CFG.maxDriftBps, 8, 80),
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
// Önce iki taraflı L2 derinliğine bak. L2 yoksa 15M USD ve üzerindeki
// adaylara tek kademede en az 2,50 USD şartını uygula.
function liquidityCheck({ bid, ask, bq = null, aq = null, quoteVolume = null, l2DepthUsd = null, notional = 150, cfg = DEFAULT_CFG } = {}) {
  if (!(bid > 0 && ask > 0 && ask >= bid)) return { ok: false, reason: 'SPARTACUS_BOOK_MISSING', spreadBps: null };
  const spreadBps = r4(((ask - bid) / ((bid + ask) / 2)) * 1e4);
  if (spreadBps > cfg.maxSpreadBps) return { ok: false, reason: 'SPARTACUS_SPREAD_TOO_WIDE', spreadBps };
  if (quoteVolume !== null && quoteVolume < cfg.minQuoteVolume) return { ok: false, reason: 'SPARTACUS_LOW_VOLUME', spreadBps, quoteVolume };
  if (l2DepthUsd !== null && l2DepthUsd > 0) {
    if (l2DepthUsd < Math.max(1500, notional * 3)) return { ok: false, reason: 'SPARTACUS_THIN_BOOK', spreadBps, l2DepthUsd: r2(l2DepthUsd) };
    return { ok: true, spreadBps, l2DepthUsd: r2(l2DepthUsd) };
  }
  const topUsd = (bq > 0 && aq > 0) ? Math.min(bq * bid, aq * ask) : null;
  const highVol = quoteVolume !== null && quoteVolume >= DEFAULT_CFG.minQuoteVolume;
  const minTopUsd = highVol ? 2.5 : (spreadBps <= 4 ? 5 : 12);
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
    // R2544.222 FIX: engine.structure() geri çekilmede fiyat EMA20 altına 1 tik sarktığında 'MIXED' döner;
    // EMA20/EMA50 ana yön rejimini koruyarak sağlıklı geri çekilme/SFP girişlerini kaçırma!
    const e20 = finite(a?.ema20), e50 = finite(a?.ema50), cl = finite(a?.close) ?? finite(arr?.[arr.length - 1]?.close);
    if (e20 > 0 && e50 > 0 && cl > 0) {
      if (e20 > e50 * 1.0005 && cl >= e50) return 'BULLISH';
      if (e20 < e50 * 0.9995 && cl <= e50) return 'BEARISH';
    }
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
  const atr15 = (() => { try { const a = fiboLib.atrSeries(k15, 14); return finite(a[a.length - 1]); } catch { return null; } })();
  const atrPct = atr5 && px > 0 ? atr5 / px : 0.004;
  const atr15Pct = atr15 && px > 0 ? atr15 / px : atrPct * 1.4;
  const ro5 = analyzed?.['5m']?.readout || (() => { try { return chartReadoutLib.chartReadout(k5, atr5 || px * 0.004, engine.pivots(k5), '5m'); } catch { return null; } })();
  const humanChart = extractHumanChart(analyzed, fibo, px);

  // R2544.221 PA-CORE: gerçek alınmamış fraktal SFP + dealingRange konumu + önündeki ilk karşı likidite duvarı + preMove
  const sfpN = k5.length >= 60 ? 3 : 2;
  const sfpN15 = k15.length >= 60 ? 3 : 2;
  const dr5 = (() => { try { return paCore.dealingRange(k5, k5.length - 1, Math.min(96, k5.length), px); } catch { return { pos: 0.5 }; } })();
  const dr15 = (() => { try { return paCore.dealingRange(k15, k15.length - 1, Math.min(96, k15.length), px); } catch { return { pos: 0.5 }; } })();
  const sw5L = (() => { try { return paCore.sweeps(k5, k5.length - 1, 'LONG', { n: sfpN, within: 2 }); } catch { return []; } })();
  const sw5S = (() => { try { return paCore.sweeps(k5, k5.length - 1, 'SHORT', { n: sfpN, within: 2 }); } catch { return []; } })();
  const sw15L = (() => { try { return paCore.sweeps(k15, k15.length - 1, 'LONG', { n: sfpN15, within: 2 }); } catch { return []; } })();
  const sw15S = (() => { try { return paCore.sweeps(k15, k15.length - 1, 'SHORT', { n: sfpN15, within: 2 }); } catch { return []; } })();
  const nxtLiqL = (() => { try { return paCore.nextLiquidity(k15, k15.length - 1, 'LONG', px); } catch { return null; } })();
  const nxtLiqS = (() => { try { return paCore.nextLiquidity(k15, k15.length - 1, 'SHORT', px); } catch { return null; } })();
  const pm5 = analyzed?.['5m']?.preMove || null;
  humanChart.paCore = {
    range5PosPct: Math.round((dr5.pos ?? 0.5) * 100),
    range15PosPct: Math.round((dr15.pos ?? 0.5) * 100),
    sweeps5m: { long: sw5L.length, short: sw5S.length },
    sweeps15m: { long: sw15L.length, short: sw15S.length },
    nextLiqLong: nxtLiqL ? { price: rPx(nxtLiqL.price), touches: nxtLiqL.touches } : null,
    nextLiqShort: nxtLiqS ? { price: rPx(nxtLiqS.price), touches: nxtLiqS.touches } : null,
    preMove: pm5?.available ? { state: pm5.state, direction: pm5.direction, score: pm5.score, reasons: pm5.reasons?.slice(0, 4) || [] } : null
  };

  // 5m & 15m mum gövde/fitil/hacim ölçümleri
  const last15 = k15[k15.length - 1];
  const rng5 = Math.max(1e-12, last5.high - last5.low);
  const body5 = Math.abs(last5.close - last5.open) / rng5;
  const loWick5 = (Math.min(last5.open, last5.close) - last5.low) / rng5;
  const hiWick5 = (last5.high - Math.max(last5.open, last5.close)) / rng5;
  const avgVol5 = k5.slice(-21, -1).reduce((a, c) => a + (finite(c.volume) || 0), 0) / Math.max(1, k5.slice(-21, -1).length);
  const volRel5 = avgVol5 > 0 ? (finite(last5.volume) || 0) / avgVol5 : 1;

  const rng15 = Math.max(1e-12, last15.high - last15.low);
  const body15 = Math.abs(last15.close - last15.open) / rng15;
  const loWick15 = (Math.min(last15.open, last15.close) - last15.low) / rng15;
  const hiWick15 = (last15.high - Math.max(last15.open, last15.close)) / rng15;
  const avgVol15 = k15.slice(-21, -1).reduce((a, c) => a + (finite(c.volume) || 0), 0) / Math.max(1, k15.slice(-21, -1).length);
  const volRel15 = avgVol15 > 0 ? (finite(last15.volume) || 0) / avgVol15 : 1;
  const liveDeltaPct = last5.close > 0 ? (px - last5.close) / last5.close : 0;

  // R2544.222: 1-2 mumluk kırılım + geri test kontrolü (dr5.pos çelişkisi kaldırıldı; yerine kırılan seviyeye yakınlık + trend + yönlü anti-chase!)
  const findBreakRetest = (arr, L, maxBarsAgo, retestTol, maxDistFromLvl) => {
    const end = arr.length - 1, last = arr[end];
    for (let k = 1; k <= maxBarsAgo; k++) {
      const bi = end - k;
      if (bi < 22) continue;
      const prior = arr.slice(bi - 20, bi);
      const lvl = L ? Math.max(...prior.map(c => c.high)) : Math.min(...prior.map(c => c.low));
      const brk = arr[bi];
      if (!(lvl > 0)) continue;
      const ok = L
        ? (brk.close > lvl * 0.999 && last.low <= lvl * (1 + retestTol) && last.close > lvl && (px - lvl) / px <= maxDistFromLvl)
        : (brk.close < lvl * 1.001 && last.high >= lvl * (1 - retestTol) && last.close < lvl && (lvl - px) / px <= maxDistFromLvl);
      if (ok) return { lvl, barsAgo: k };
    }
    return null;
  };

  // Her iki yönü bağımsız değerlendir (LONG + SHORT tam simetrik; kovalama ve duvar dibi girişi YASAK!)
  const candidates = [];
  const skipNotes = [];
  for (const side of ['LONG', 'SHORT']) {
    if (side === 'LONG' && !cfg.longEnabled) continue;
    if (side === 'SHORT' && !cfg.shortEnabled) continue;
    const L = side === 'LONG';
    const ro = ro5;
    const cg = (() => { try { return chartReadoutLib.locationChaseGate({ side, frames: analyzed, price: px }); } catch { return null; } })();
    const chase = cg?.ok === false ? 'HIGH' : String(ro?.stretch?.chaseRisk?.[side] || '').toUpperCase();
    const stretchState = String(ro?.stretch?.state || '').toUpperCase();
    const emaAtr5 = finite(ro?.stretch?.ema20Atr) ?? 0;

    // 0) AÇIK MUM ŞOK KALKANI: kapanmamış canlı mum ters yöne max(%1.0, 1.1×ATR5) sert kırıldıysa o yöne kör girme
    const shockLim = Math.max(0.010, atrPct * 1.1);
    if ((L && liveDeltaPct < -shockLim) || (!L && liveDeltaPct > shockLim)) { skipNotes.push('ACIK_MUM_TERS'); continue; }

    // 1) YÖNLÜ KOVALAMA & AŞIRI UZAMA KALKANI (R2544.222 FIX: yönsüz stretchState kaldırıldı — ters yön dönüş/SFP fırsatlarını artık öldürmüyor!)
    const overstretchedSide = L ? (emaAtr5 > 1.90 || (rsi15 !== null && rsi15 >= 75)) : (emaAtr5 < -1.90 || (rsi15 !== null && rsi15 <= 25));
    if (overstretchedSide) { skipNotes.push('KOVALAMA_ENGELI'); continue; }
    const pullbackChasing = chase === 'HIGH' || (L ? emaAtr5 > 1.50 : emaAtr5 < -1.50);

    const hardAgainst = L ? (bias.h1 === 'BEARISH' && bias.h4 === 'BEARISH') : (bias.h1 === 'BULLISH' && bias.h4 === 'BULLISH');
    const htfAlign = L ? (bias.m15 === 'BULLISH' || bias.h1 === 'BULLISH') : (bias.m15 === 'BEARISH' || bias.h1 === 'BEARISH');
    const tr15Ok = L ? (bias.m15 === 'BULLISH') : (bias.m15 === 'BEARISH');
    const confirm5 = L ? (last5.close > last5.open) : (last5.close < last5.open);
    const confirm15 = L ? (last15.close > last15.open) : (last15.close < last15.open);

    const win12 = k5.slice(-12);
    const swingLo = Math.min(...win12.map(c => c.low)), swingHi = Math.max(...win12.map(c => c.high));

    // KURULUM 1 (5.2 gün 20-coin kanıtı: +1.38R, %57 win, SHORT +14.3R): BREAK_RETEST_15M
    // 1-2 mum önce 15m Prior20 kırıldı → son 15m mum kırılan seviyeye geri test edip yakın mesafeden (<=%1.2) hacimle tuttu; 15m zirve/dip aşımı (dr15 > %88 / < %12) yasak!
    const br15LocOk = L ? (dr15.pos <= 0.88) : (dr15.pos >= 0.12);
    const br15Hit = (tr15Ok && !hardAgainst && br15LocOk && confirm15 && body15 >= 0.30 && volRel15 >= 1.00)
      ? findBreakRetest(k15, L, 2, 0.004, 0.012) : null;
    const breakRetest15 = !!br15Hit;

    // R2544.225: BREAK_RETEST_5M (5.2g backtest -1.05R PF 0.87 + canlı PNUT -1.42R/-7.14$ dr5:%103) devre dışı bırakıldı.
    const br5Hit = null;
    const breakRetest5 = false;

    // KURULUM 3 (20-coin kanıtı: 5m SFP+Trend %71.9 win +7.41R PF 1.71; 15m SFP+Trend +2.82R PF 1.32): SWEEP_RECLAIM — GERÇEK FRAKTAL SFP + 15M TREND!
    // R2544.222 FIX: Ters trend SFP (-9.12R, PF 0.25) kapatıldı; 15m SFP hem 15m hem 5m onay mumunu kabul eder!
    const sfpHits5 = L ? sw5L : sw5S;
    const sfpHits15 = L ? sw15L : sw15S;
    const hasTrueSfp = sfpHits5.length > 0 || sfpHits15.length > 0;
    const rejWick5 = L ? loWick5 : hiWick5;
    const rejWick15 = L ? loWick15 : hiWick15;
    const strongRej5 = confirm5 && (rejWick5 >= 0.26 || (body5 >= 0.35 && volRel5 >= 1.10));
    const strongRej15 = confirm15 && (rejWick15 >= 0.25 || (body15 >= 0.35 && volRel15 >= 1.05));
    const sfpLocOk = L ? (dr5.pos <= 0.56) : (dr5.pos >= 0.44);
    const sfpConfirm = (sfpHits5.length > 0 && strongRej5) || (sfpHits15.length > 0 && (strongRej15 || strongRej5));
    const sfpHit = !pullbackChasing && tr15Ok && !hardAgainst && hasTrueSfp && sfpConfirm && sfpLocOk;

    // KURULUM 4 (R2544.225 FIX): FIBO_OB_SFP_CONFLUENCE — 15m bölge disiplini (L<=%62, S>=%38) + gerçek red fitili (>=%22; USAR fitil %0 / 15m:%80 girişini engeller!)
    const obNear = humanChart.orderBlocks.some(o => o.near && !o.broken && (L ? o.side === 'BULL' : o.side === 'BEAR'));
    const fvgNear = humanChart.fvg.some(g => g.near && (L ? g.side === 'BULL' : g.side === 'BEAR'));
    const tlNear = humanChart.trendLines.some(t => t.active && Math.abs(t.distancePct ?? 99) <= 0.7 && (L ? /SUPPORT|BULL/i.test(t.kind) : /RESIST|BEAR/i.test(t.kind)));
    const inOte = L ? (humanChart.fiboOte.inLongOte === true) : (humanChart.fiboOte.inShortOte === true);
    const zoneConfluence = obNear || fvgNear || inOte || tlNear;
    const zoneLocOk = L ? (dr5.pos <= 0.56 && dr15.pos <= 0.62) : (dr5.pos >= 0.44 && dr15.pos >= 0.38);
    const hasRealWick = rejWick5 >= 0.22 || rejWick15 >= 0.22;
    const zoneTrigger = hasRealWick && (hasTrueSfp || (rejWick5 >= 0.35 && body5 >= 0.25 && volRel5 >= 1.15));
    const confluenceHit = !pullbackChasing && zoneConfluence && zoneLocOk && zoneTrigger && confirm5 && tr15Ok && htfAlign && !hardAgainst;

    const setup = breakRetest15 ? 'BREAK_RETEST_15M' : (sfpHit ? 'SWEEP_RECLAIM' : (breakRetest5 ? 'BREAK_RETEST_5M' : (confluenceHit ? 'FIBO_OB_SFP_CONFLUENCE' : null)));
    if (!setup) {
      if (pullbackChasing && hasTrueSfp) skipNotes.push('KOVALAMA_ENGELI');
      else if (!tr15Ok) skipNotes.push('TREND_BEKLENIYOR');
      continue;
    }

    // Yapısal stop (kırılım/süpürme fitilinin arkası; max %2.6 ile marj koruması)
    let rawStopPx;
    if (setup === 'BREAK_RETEST_15M') {
      rawStopPx = L ? Math.min(last15.low, br15Hit.lvl) * 0.998 : Math.max(last15.high, br15Hit.lvl) * 1.002;
    } else if (setup === 'BREAK_RETEST_5M') {
      rawStopPx = L ? Math.min(last5.low, br5Hit.lvl) * 0.9985 : Math.max(last5.high, br5Hit.lvl) * 1.0015;
    } else if (setup === 'SWEEP_RECLAIM') {
      const swExt = sfpHits5.length ? sfpHits5[sfpHits5.length - 1].extreme : (sfpHits15.length ? sfpHits15[sfpHits15.length - 1].extreme : (L ? swingLo : swingHi));
      rawStopPx = L ? Math.min(swExt, last5.low) * 0.9985 : Math.max(swExt, last5.high) * 1.0015;
    } else {
      rawStopPx = L ? Math.min(swingLo, last5.low) * 0.9985 : Math.max(swingHi, last5.high) * 1.0015;
    }
    const rawStopPct = Math.abs(px - rawStopPx) / px;
    const atrFloor = setup === 'BREAK_RETEST_15M' ? atr15Pct * 1.1 : atrPct * 1.35;
    const stopPct = clamp(Math.max(rawStopPct, atrFloor), cfg.minStopPct, cfg.maxStopPct);
    const stopPx = L ? px * (1 - stopPct) : px * (1 + stopPct);

    // 2) ÖNÜNDEKİ LİKİDİTE DUVARI MESAFE KALKANI (pa-core.js nextLiquidity >= 1.5R — duvar dibinde giriş YASAK!)
    const nxtPool = L ? nxtLiqL : nxtLiqS;
    const nextLiqPx = nxtPool ? rPx(nxtPool.price) : null;
    const nextLiqR = nxtPool ? r2(Math.abs(nxtPool.price - px) / (px * stopPct)) : null;
    const minRoom = finite(cfg.minLiqRoomR) ?? DEFAULT_CFG.minLiqRoomR;
    if (nextLiqR !== null && nextLiqR < minRoom) { skipNotes.push(`DUVAR_YAKIN (${nextLiqR}R)`); continue; }

    // Hedef: bir sonraki likidite havuzunun hemen önü (veya en az minRR)
    const poolTargetPct = nxtPool ? Math.abs(paCore.targetBeforePool(nxtPool, side, 0.001) - px) / px : null;
    const targetPct = poolTargetPct && poolTargetPct >= stopPct * 1.6 && poolTargetPct <= stopPct * 4 ? poolTargetPct : stopPct * cfg.minRR;
    const targetPx = L ? px * (1 + targetPct) : px * (1 - targetPct);

    // Kaldıraç güvenlik kontrolü: tasfiye her zaman stoptan sonra
    const levSafe = safeLeverage(cfg.leverage, stopPct, Math.max(25, cfg.leverage));
    if (!levSafe) { skipNotes.push('KALDIRAC_SINIR'); continue; }

    let score = 55;
    if (setup === 'SWEEP_RECLAIM') score += 19;
    if (setup === 'BREAK_RETEST_15M') score += 17;
    if (setup === 'BREAK_RETEST_5M') score += 13;
    if (setup === 'FIBO_OB_SFP_CONFLUENCE') score += 13;
    if (htfAlign) score += 10;
    if (hasTrueSfp) score += 8;
    if (obNear || fvgNear) score += 7;
    if (inOte) score += 7;
    if (tlNear) score += 5;
    if (nextLiqR === null || nextLiqR >= 2.5) score += 6;
    if (pm5?.available && pm5.direction === side && pm5.score >= 45) score += 5;

    const tags = [];
    if (setup === 'BREAK_RETEST_15M') tags.push(`15m S/R kırılım-geri test (seviye ${rPx(br15Hit.lvl)}, hacim ${r2(volRel15)}x)`);
    else if (setup === 'BREAK_RETEST_5M') tags.push(`5m kırılım-geri test + 15m trend (seviye ${rPx(br5Hit.lvl)})`);
    else if (setup === 'SWEEP_RECLAIM') tags.push(`Gerçek fraktal SFP + 15m trend (5m:${sfpHits5.length}/15m:${sfpHits15.length}, fitil %${Math.round(Math.max(rejWick5, sfpHits15.length ? rejWick15 : 0) * 100)})`);
    else tags.push(`Bölge birleşimi (${[obNear ? 'OB' : '', fvgNear ? 'FVG' : '', inOte ? 'Fibo OTE' : '', tlNear ? 'Trend' : ''].filter(Boolean).join('+')} + fitil %${Math.round(rejWick5 * 100)})`);
    tags.push(`aralık 5m:%${Math.round(dr5.pos * 100)} / 15m:%${Math.round(dr15.pos * 100)}`);
    tags.push(nextLiqR !== null ? `önündeki likidite ${nextLiqR}R (${nextLiqPx})` : 'önü açık (yakın duvar yok)');
    const entryReasonTr = tags.join(' • ');

    candidates.push({
      sym, side, setup, score, px: rPx(px), stopPx: rPx(stopPx), targetPx: rPx(targetPx),
      stopPct: r4(stopPct), targetPct: r4(targetPct), rr: r2(targetPct / stopPct),
      nextLiqPx, nextLiqR, entryReasonTr,
      safeLev: levSafe, bias, rsi15: r2(rsi15), atrPct: r4(atrPct),
      tier: ticker?.tier || null, rank: ticker?.rank ?? null,
      relativeVolume: { m5: r2(volRel5), m15: r2(volRel15) },
      humanChart,
      readout: { chase: chase || 'LOW', stretch: stretchState || 'NORMAL', squeeze: String(ro?.squeeze?.state || 'OFF').toUpperCase(), liquidity: hasTrueSfp ? 'TRUE_SFP_RECLAIMED' : (humanChart.liquidity?.lastSweep || 'NONE') }
    });
  }
  if (!candidates.length) {
    const skipReason = skipNotes.find(x => x.startsWith('DUVAR_YAKIN')) || skipNotes.find(x => x === 'ACIK_MUM_TERS') || skipNotes.find(x => x === 'KOVALAMA_ENGELI') || (bias.m15 === 'NEUTRAL' ? 'TREND_YATAY' : 'KURULUM_BEKLENIYOR');
    return { ok: false, reason: 'SPARTACUS_NO_SETUP', skipReason, bias, rsi15: r2(rsi15), humanChart };
  }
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
  let archiveCache = { at: 0, counts: { top3: 0, zirve5: 0, anlik: 0, total: 0, live: 0 }, rows: [] };
  function loadArchive() {
    const now = clock();
    if (archiveCache.at && now - archiveCache.at < 300e3) return archiveCache;
    if (!dataDir) return archiveCache;
    const rows = [];
    const pushRows = (arr, src) => {
      for (const x of Array.isArray(arr) ? arr : []) {
        if (!x || typeof x !== 'object') continue;
        const sym = String(x.symbol || x.sym || '').toUpperCase();
        const side = String(x.side || '').toUpperCase();
        if (!sym || !['LONG', 'SHORT'].includes(side)) continue;
        const r = finite(x.rMultiple ?? x.r ?? x.netR);
        const net = finite(x.netPnl ?? x.netUsd ?? x.pnlUsd);
        const win = x.verdict ? String(x.verdict).toUpperCase() === 'WIN' : (r !== null ? r > 0 : (net !== null ? net > 0 : null));
        if (win === null && r === null && net === null) continue;
        rows.push({
          src, sym, side,
          mode: String(x.mode || 'TEST').toUpperCase(),
          r, net, win: win === true,
          mfeR: finite(x.mfeR),
          lessonTr: typeof x.lessonTr === 'string' && x.lessonTr.trim() ? x.lessonTr.trim() : null
        });
      }
    };
    let top3 = 0, zirve5 = 0, anlik = 0;
    try {
      const t = JSON.parse(fs.readFileSync(path.join(dataDir, 'top3-hunter-state.json'), 'utf8'));
      const lt = Array.isArray(t?.lessons) ? t.lessons : [];
      const lz = Array.isArray(t?.z5?.lessons) ? t.z5.lessons : [];
      top3 = lt.length; zirve5 = lz.length;
      pushRows(lt, 'TOP3'); pushRows(lz, 'ZIRVE5');
    } catch {}
    try {
      const a = JSON.parse(fs.readFileSync(path.join(dataDir, 'anlik', 'anlik-dersler.json'), 'utf8'));
      if (Array.isArray(a)) { anlik = a.length; pushRows(a, 'ANLIK'); }
    } catch {}
    const live = rows.filter(x => x.mode === 'LIVE').length;
    archiveCache = { at: now, counts: { top3, zirve5, anlik, total: top3 + zirve5 + anlik, live }, rows };
    return archiveCache;
  }
  function legacyCounts() {
    const c = loadArchive().counts;
    return { top3: c.top3, zirve5: c.zirve5, anlik: c.anlik };
  }
  function archiveStats(arr) {
    const n = arr.length;
    if (!n) return { n: 0, liveN: 0, winPct: null, avgR: null, netUsd: 0 };
    const wins = arr.filter(x => x.win).length;
    const liveN = arr.filter(x => x.mode === 'LIVE').length;
    const rs = arr.map(x => x.r).filter(v => v !== null);
    const nets = arr.map(x => x.net).filter(v => v !== null);
    return {
      n, liveN,
      winPct: Math.round(100 * wins / n),
      avgR: rs.length ? r4(rs.reduce((a, b) => a + b, 0) / rs.length) : null,
      netUsd: r2(nets.reduce((a, b) => a + b, 0))
    };
  }
  function buildAdvisories({ sym = null, side = null, setup = null } = {}) {
    const arch = loadArchive();
    const liveArch = arch.rows.filter(x => x.mode === 'LIVE');
    const combinedLive = [
      ...lessons.map(x => ({ sym: x.sym, side: x.side, r: finite(x.rMultiple), net: finite(x.netUsd), win: (Number(x.netUsd) || 0) > 0, mode: x.mode })),
      ...liveArch
    ];
    const adv = [];
    // 1) Aday coin bazlı birleşik geçmiş (SPARTACUS + 794 Arşiv)
    if (sym) {
      const sRows = lessons.filter(x => x.sym === sym);
      const aRows = arch.rows.filter(x => x.sym === sym);
      const allSym = [...sRows.map(x => ({ r: finite(x.rMultiple), net: finite(x.netUsd), win: (Number(x.netUsd) || 0) > 0, mode: x.mode })), ...aRows];
      const st = archiveStats(allSym);
      if (st.n >= 3 && st.avgR !== null && st.avgR <= -0.25) {
        adv.push(`COİN UYARISI (${sym}): Toplam ${st.n} geçmiş işlemde (canlı:${st.liveN}) %${st.winPct} başarı, ort ${st.avgR.toFixed(2)}R — yalnız çok net yapı + L2 teyidinde onayla.`);
      } else if (st.n >= 3 && st.avgR !== null && st.avgR >= 0.15) {
        adv.push(`COİN AVANTAJI (${sym}): Toplam ${st.n} geçmiş işlemde %${st.winPct} başarı, ort +${st.avgR.toFixed(2)}R — geçmiş tepkisi güçlü.`);
      }
    }
    // 2) Kurulum + yön bazlı SPARTACUS geçmişi
    if (setup && side) {
      const ss = statsOf(lessons.filter(x => x.setup === setup && x.side === side));
      if (ss.n >= 3 && ss.avgR !== null && ss.avgR <= -0.20) {
        adv.push(`KURULUM DİKKAT (${setup} ${side}): ${ss.n} SPARTACUS işleminde %${ss.winPct} başarı, ort ${ss.avgR.toFixed(2)}R — ekstra teyit ara.`);
      } else if (ss.n >= 3 && ss.avgR !== null && ss.avgR >= 0.15) {
        adv.push(`KURULUM GÜÇLÜ (${setup} ${side}): ${ss.n} SPARTACUS işleminde %${ss.winPct} başarı, ort +${ss.avgR.toFixed(2)}R.`);
      }
    }
    // 3) Birleşik canlı (SPARTACUS + Canlı Arşiv) yön dengesi
    const lg = archiveStats(combinedLive.filter(x => x.side === 'LONG'));
    const sh = archiveStats(combinedLive.filter(x => x.side === 'SHORT'));
    if (lg.n + sh.n >= 6) {
      adv.push(`CANLI YÖN KARNESİ (${lg.n + sh.n} işlem): LONG ${lg.n} işlem (%${lg.winPct ?? 0}, ort ${lg.avgR != null ? lg.avgR.toFixed(2) + 'R' : '—'}) • SHORT ${sh.n} işlem (%${sh.winPct ?? 0}, ort ${sh.avgR != null ? sh.avgR.toFixed(2) + 'R' : '—'}).`);
    }
    // 4) Sık kaybettiren / sık kazandıran coinler (birleşik canlı + arşiv)
    const bySym = new Map();
    for (const x of combinedLive) {
      if (!x.sym) continue;
      if (!bySym.has(x.sym)) bySym.set(x.sym, []);
      bySym.get(x.sym).push(x);
    }
    const weakCoins = [], strongCoins = [];
    for (const [k, arr] of bySym.entries()) {
      const st = archiveStats(arr);
      if (st.n >= 4 && st.avgR !== null && st.avgR <= -0.25) weakCoins.push({ sym: k, n: st.n, avgR: st.avgR });
      if (st.n >= 3 && st.avgR !== null && st.avgR >= 0.15) strongCoins.push({ sym: k, n: st.n, avgR: st.avgR });
    }
    weakCoins.sort((a, b) => a.avgR - b.avgR);
    strongCoins.sort((a, b) => b.avgR - a.avgR);
    if (weakCoins.length) {
      adv.push(`RİSKLİ COİNLER (sık zarar): ${weakCoins.slice(0, 4).map(c => `${c.sym.replace(/USDT$/, '')}(${c.n}işl ${c.avgR.toFixed(2)}R)`).join(', ')} — zayıf kurulumda RED ver.`);
    }
    if (strongCoins.length) {
      adv.push(`GÜÇLÜ COİNLER (pozitif R): ${strongCoins.slice(0, 4).map(c => `${c.sym.replace(/USDT$/, '')}(${c.n}işl +${c.avgR.toFixed(2)}R)`).join(', ')}.`);
    }
    // 5) Kayma / kârdan dönme yürütme dersi
    const hiSlip = lessons.filter(x => (Number(x.netUsd) || 0) < 0 && Math.abs(finite(x.slippageBps) || 0) >= 12).length;
    const giveback = lessons.filter(x => (Number(x.netUsd) || 0) < 0 && (finite(x.mfeR) || 0) >= 0.8).length;
    if (hiSlip >= 2) adv.push(`YÜRÜTME DERSİ: ${hiSlip} zararlı işlemde >=12 bps kayma oluştu — oynak mumda SMART_LIMIT tercih et.`);
    if (giveback >= 1) adv.push(`KÂR KORUMA DERSİ: ${giveback} işlem +0.8R kârdan zarara döndü — direnç/destekte kâr kilidini koru.`);
    return adv.slice(0, 6);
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
    const arch = loadArchive();
    const archCoin = sym ? arch.rows.filter(x => x.sym === sym) : [];
    const archSide = side ? arch.rows.filter(x => x.side === side && x.mode === 'LIVE') : [];
    const liveArch = arch.rows.filter(x => x.mode === 'LIVE');
    return {
      overall: all.total,
      thisSetupSide: statsOf(setupRows),
      thisCoin: statsOf(coinRows),
      last5: lessons.slice(-5).map(x => ({ sym: x.sym, side: x.side, setup: x.setup, why: x.why, r: x.rMultiple, net: x.netUsd, slipBps: x.slippageBps, diag: x.diagnosis })),
      archive: {
        counts: arch.counts,
        liveOverall: archiveStats(liveArch),
        thisCoin: archiveStats(archCoin),
        thisSideLive: archiveStats(archSide),
        coinLessons: archCoin.filter(x => x.lessonTr).slice(-2).map(x => x.lessonTr.slice(0, 120))
      },
      advisories: buildAdvisories({ sym, side, setup })
    };
  }
  function archiveSummary() {
    const arch = loadArchive();
    return { counts: arch.counts, liveOverall: archiveStats(arch.rows.filter(x => x.mode === 'LIVE')) };
  }
  return { record, digest, jevContext, buildAdvisories, archiveSummary, all: () => lessons, statsOf };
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
  const lots = new Map(), inflight = new Set(), cooldown = new Map(), rejectCooldown = new Map(), recentDecisions = [];
  let filters = { at: 0, map: null }, hedge = { at: 0, mode: null, v: false };
  let timers = [], scanning = false, managing = false, lastPosCheck = 0, lastError = null;
  let lastUniverse = [], lastChart = null, lastCommittee = null, lastJevVerdict = null;
  const chartsBySym = new Map(), derivCache = new Map();
  let knowledge = loadCleanKnowledge(dataDir);
  const telemetry = {
    startedAt: clock(), scans: 0, lastScanAt: null, lastUniverseCount: 0, setupsFound: 0,
    blocked: {}, jevCalls: 0, jevOk: 0, jevRejects: 0, committeeCalls: 0, goxelChecks: 0,
    stopMoves: 0, partialTps: 0, entriesOpened: 0, makerFills: 0, marketFills: 0,
    evGate: { evOnly: 0, confidenceOnly: 0, both: 0, passed: 0 }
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

  // Giriş yürütmesi: SMART_LIMIT (8bps kayma korumalı limit) veya MARKET (gerçek dolum doğrulamalı + ayrıntılı giriş/çıkış kaydı)
  async function openLot({ cand, book, l2DepthUsd = null, goxel = null, micro = null, liq = null, derivatives = null, committee = null, jev = null, evInfo = null, driftBps = null, entryStyle = null, leverageWant = null } = {}) {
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
      const liqOk = liquidityCheck({ bid: book?.bid, ask: book?.ask, bq: book?.bq, aq: book?.aq, l2DepthUsd, notional, cfg });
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
      const commSum = committee ? `${committee.majority || '?'} (${committee.approve ?? 0}/${committee.voters ?? 0})` : null;
      const lot = {
        id, sym: cand.sym, side: cand.side, setup: cand.setup, mode, qty: executed, origQty: executed,
        entryPrice: ep, signalPx: refPx, scanPx: cand.px, driftBps: driftBps ?? null, slippageBps, spreadBps: liqOk.spreadBps,
        stopPx, initialStopPx: stopPx, targetPx: tickPx(L ? ep * (1 + cand.targetPct) : ep * (1 - cand.targetPct), f.tickSize, L ? 'up' : 'down'),
        nextLiqPx: cand.nextLiqPx ?? null, nextLiqR: cand.nextLiqR ?? null,
        entryReasonTr: cand.entryReasonTr || null,
        p1R: evInfo?.p1R ?? finite(jev?.p1R), evR: evInfo?.evR ?? null, jevConf: evInfo?.confidence ?? finite(jev?.confidence),
        committeeSummary: commSum, microState: micro?.state || null,
        oiDelta5m: derivatives?.oi?.delta5mPct ?? null, fundingPct: derivatives?.funding?.ratePct ?? null,
        stopAlgoId: stop.ok ? stop.algoId : null, tickSize: f.tickSize, lotStep: f.lotStep, minQty: f.minQty,
        hedge: hm, leverage: lev, marginQuote: cfg.marginQuote, slPct: cand.stopPct, tpPct: cand.targetPct,
        fillType, openedAt: clock(), bestPx: ep, bestPct: 0, worstPct: 0, curPx: ep, curPct: 0,
        stopPhase: 'KORUMA', stopMoves: 0, partialDone: false, lastMoveAt: 0,
        stopHistory: [], jevManageLog: [],
        lastJev: jev ? { action: 'APPROVE', at: clock(), p1R: evInfo?.p1R ?? finite(jev?.p1R), evR: evInfo?.evR ?? null } : null,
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
      pushDecision({ at: clock(), sym: cand.sym, side: cand.side, setup: cand.setup, action: 'OPEN', fillType, ep, stopPx, leverage: lev, slippageBps, driftBps, p1R: lot.p1R, evR: lot.evR, reason: cand.entryReasonTr || null });
      journal('SPARTACUS_ACILDI', cand.sym, { id, mode, side: cand.side, setup: cand.setup, fillType, qty: executed, entry: ep, stop: stopPx, target: lot.targetPx, nextLiqR: lot.nextLiqR, p1R: lot.p1R, evR: lot.evR, jevConf: lot.jevConf, committee: commSum, microState: lot.microState, oiDelta5m: lot.oiDelta5m, fundingPct: lot.fundingPct, entryReasonTr: lot.entryReasonTr, leverage: lev, marginQuote: cfg.marginQuote, slippageBps, driftBps, spreadBps: liqOk.spreadBps, latencyMs: clock() - t0 });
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
    const oldPx = l.stopPx; l.stopPx = px; l.stopAlgoId = ns.algoId; l.stopPhase = phase || l.stopPhase; l.stopMoves = nextIdx; l.lastMoveAt = clock(); telemetry.stopMoves++;
    if (!Array.isArray(l.stopHistory)) l.stopHistory = [];
    l.stopHistory.push({ at: l.lastMoveAt, from: oldPx, to: px, phase: l.stopPhase, reason: reason || null, bestR: r2((l.bestPct || 0) / (l.slPct || 0.01)) });
    if (l.stopHistory.length > 8) l.stopHistory = l.stopHistory.slice(-8);
    saveOpen();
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
    // Kalan miktar için güvenli başa baş stop güncelle (volatilite tamponlu)
    const L = l.side === 'LONG', beBuf = Math.max(TRAIL.beFeeBuf, (l.slPct || 0.01) * TRAIL.beSlFrac);
    const bePx = L ? l.entryPrice * (1 + beBuf) : l.entryPrice * (1 - beBuf);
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
      sec: Math.round((now - l.openedAt) / 100) / 10, entry: l.entryPrice, exit: rPx(exit),
      initialStop: l.initialStopPx ?? l.stopPx, finalStop: l.stopPx, target: l.targetPx ?? null,
      stopPhase: l.stopPhase || 'KORUMA', stopMoves: l.stopMoves || 0, partialDone: l.partialDone === true,
      qty: l.origQty || l.qty, leverage: l.leverage, marginQuote: l.marginQuote, slPct: l.slPct,
      slippageBps: l.slippageBps, driftBps: l.driftBps ?? null, spreadBps: l.spreadBps, goxelAgainst: l.goxelAgainst,
      nextLiqR: l.nextLiqR ?? null, p1R: l.p1R ?? null, evR: l.evR ?? null, jevConf: l.jevConf ?? null,
      committeeSummary: l.committeeSummary || null, microState: l.microState || null,
      oiDelta5m: l.oiDelta5m ?? null, fundingPct: l.fundingPct ?? null,
      entryReasonTr: l.entryReasonTr || null,
      stopHistory: Array.isArray(l.stopHistory) ? l.stopHistory.slice(-5) : [],
      jevManageLog: Array.isArray(l.jevManageLog) ? l.jevManageLog.slice(-5) : [],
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
    const beBuf = Math.max(TRAIL.beFeeBuf, l.slPct * TRAIL.beSlFrac);
    let lvlPct = null, phase = null;
    if (bestR >= TRAIL.trailStartR) {
      const gap = bestR >= TRAIL.tightAtR ? TRAIL.tightGapR : TRAIL.trailGapR;
      lvlPct = Math.max(beBuf, (l.bestPct || 0) - gap * l.slPct); phase = 'IZ_SUREN';
    } else if (bestR >= TRAIL.beAtR) {
      lvlPct = beBuf; phase = 'BASABAS';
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
    l.lastJev = { action: act, at: now, reason: reason || null };
    if (!Array.isArray(l.jevManageLog)) l.jevManageLog = [];
    l.jevManageLog.push({ at: now, action: act, pnlR: r2((l.curPct || 0) / (l.slPct || 0.01)), reason: reason || null });
    if (l.jevManageLog.length > 8) l.jevManageLog = l.jevManageLog.slice(-8);
    saveOpen();
    if (act === 'EXIT_NOW') return closeLot(l, 'JEV_CIK');
    if (act === 'PARTIAL_TP') return partialTakeProfit(l, 'JEV_PARTIAL');
    if (act === 'TIGHTEN') {
      // R2544.225 FIX: Erken TIGHTEN (+0.25R/+0.32R'de PIEVERSE & USAR boğulması) engeli:
      // Pozisyon henüz +0.55R kârı (veya +0.65R MFE) görmeden stopu giriş dibine çekip komisyona yem etme!
      const L = l.side === 'LONG', curPct = l.curPct || 0, slPct = l.slPct || 0.01;
      const curR = curPct / slPct, bestR = (l.bestPct || 0) / slPct;
      if (curR < TRAIL.jevTightMinR && bestR < 0.65) {
        return { ok: false, reason: 'TIGHTEN_TOO_EARLY' };
      }
      const gap = Math.max(TRAIL.jevTightMinPct, TRAIL.jevTightGapR * slPct);
      const beBuf = Math.max(TRAIL.beFeeBuf, slPct * TRAIL.beSlFrac);
      const lvlPct = curPct > beBuf ? Math.max(beBuf, curPct - gap) : (curPct - gap);
      return moveStop(l, L ? l.entryPrice * (1 + lvlPct) : l.entryPrice * (1 - lvlPct), lvlPct >= beBuf ? 'IZ_SUREN' : 'JEV_SIKI', 'JEV_TIGHTEN');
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
        // R2544.221: +1.20R görüldüğünde otomatik %40 kısmi kâr al + kalanı güvenli başabaşa çek!
        const bestRNow = l.slPct > 0 ? (l.bestPct || 0) / l.slPct : 0;
        if (!l.partialDone && bestRNow >= TRAIL.autoPartialAtR) {
          await partialTakeProfit(l, 'OTO_KISMI_KAR').catch(() => null);
        }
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
      // JEV açık pozisyon yönetimi (60 sn'de bir; canlı 5m/15m yapı + fitil + L2 akış bağlamıyla!)
      cfg = readConfig(root);
      if (cfg.jevEnabled && typeof jevManage === 'function' && lots.size) {
        const due = [...lots.values()].filter(l => l.status === 'OPEN' && now - (l.lastJev?.at || 0) >= 55e3);
        if (due.length) {
          const openList = await Promise.all(due.map(async l => {
            let chartPulse = null;
            if (typeof fetchFrames === 'function') {
              try {
                const fr = await fetchFrames(l.sym);
                const k5 = normCandles(fr?.['5m']), k15 = normCandles(fr?.['15m']);
                const a5 = Array.isArray(k5) && k5.length >= 20 ? engine.structure(k5, '5m') : null;
                const a15 = Array.isArray(k15) && k15.length >= 20 ? engine.structure(k15, '15m') : null;
                const mLive = typeof microstructureOf === 'function' ? await Promise.resolve(microstructureOf(l.sym, l.side, null)).catch(() => null) : null;
                chartPulse = {
                  m5Trend: a5?.trend || null, m15Trend: a15?.trend || null,
                  m5Bos: a5?.breakOfStructure || a5?.swingStructure?.event || null,
                  m15Bos: a15?.breakOfStructure || a15?.swingStructure?.event || null,
                  m5Candle: a5?.candle ? { dir: a5.candle.direction, bodyPct: a5.candle.bodyPct, upWick: a5.candle.upperWickPct, loWick: a5.candle.lowerWickPct } : null,
                  rsi15: a15?.rsi14 ?? null,
                  microState: mLive?.state || null, cvd120s: mLive?.cvdQuote120s ?? null
                };
              } catch {}
            }
            return {
              id: l.id, sym: l.sym, side: l.side, setup: l.setup, ageSec: Math.round((now - l.openedAt) / 1000),
              entry: l.entryPrice, curPx: l.curPx, stopPx: l.stopPx, targetPx: l.targetPx ?? null,
              stopPhase: l.stopPhase, partialDone: l.partialDone,
              pnlPct: r2((l.curPct || 0) * 100), pnlR: r2((l.curPct || 0) / l.slPct), mfeR: r2((l.bestPct || 0) / l.slPct),
              maeR: r2((l.worstPct || 0) / l.slPct), slippageBps: l.slippageBps, chartPulse
            };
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
      const list = (Array.isArray(uni) ? uni : []).slice(0, 16);
      telemetry.lastUniverseCount = list.length;
      if (!list.length) return { ok: true, scanned: 0 };
      const uniRows = list.map((it, idx) => ({
        sym: String(it?.symbol || it || '').toUpperCase(),
        tier: it?.tier || (idx < 6 ? 'TOP6' : (idx < 12 ? 'ADAY' : 'VOLATIL')),
        rank: finite(it?.rank) ?? (idx + 1),
        chg24: finite(it?.priceChangePercent) !== null ? r2(Number(it.priceChangePercent)) : null,
        volM: finite(it?.quoteVolume) !== null ? r2(Number(it.quoteVolume) / 1e6) : null,
        velocity: finite(it?.velocity),
        approach: it?.approach || null,
        spreadBps: null, setup: null, side: null, formations: 0, skipReason: null
      }));
      lastUniverse = uniRows;
      // R2544.220: tüm aday evreni WebSocket emir defteri / aggTrade / forceOrder akışına önceden abone et
      if (typeof warmSymbol === 'function') {
        for (const u of uniRows) if (/^[A-Z0-9]{1,28}USDT$/.test(u.sym)) { try { warmSymbol(u.sym); } catch {} }
      }
      const getDerivCached = async sym => {
        if (typeof derivativesOf !== 'function') return null;
        const nowD = clock(), hit = derivCache.get(sym);
        if (hit && nowD - hit.at < 60e3 && hit.val?.available) return hit.val;
        const d = await Promise.resolve(derivativesOf(sym)).catch(() => null);
        if (d) derivCache.set(sym, { at: nowD, val: d });
        if (derivCache.size > 40) { const k0 = derivCache.keys().next().value; derivCache.delete(k0); }
        return d;
      };
      const keepSyms = new Set(uniRows.map(u => u.sym));
      for (const l of lots.values()) keepSyms.add(l.sym);
      for (const k of [...chartsBySym.keys()]) if (!keepSyms.has(k)) chartsBySym.delete(k);

      for (let idx = 0; idx < list.length; idx++) {
        const item = list[idx], uRow = uniRows[idx];
        const sym = uRow.sym;
        if (!/^[A-Z0-9]{1,28}USDT$/.test(sym)) continue;
        if (lots.size + inflight.size >= cfg.maxPositions) break;
        if (hasOpen(sym) || symbolBusy(sym) || (clock() - (cooldown.get(sym) || 0) < cfg.cooldownMin * 60e3)) {
          uRow.skipReason = hasOpen(sym) ? 'ACIK_POZ' : 'BEKLEME_SURESI';
          continue;
        }

        const book = typeof fetchBook === 'function' ? await fetchBook(sym).catch(() => null) : null;
        const snapMicro0 = typeof microstructureOf === 'function' ? await Promise.resolve(microstructureOf(sym, 'LONG', null)).catch(() => null) : null;
        const l2DepthUsd = finite(snapMicro0?.l2DepthUsd);
        if (book) {
          const lc = liquidityCheck({ bid: book.bid, ask: book.ask, bq: book.bq, aq: book.aq, quoteVolume: finite(item?.quoteVolume), l2DepthUsd, notional: cfg.marginQuote * cfg.leverage, cfg });
          uRow.spreadBps = lc.spreadBps;
          if (!lc.ok) {
            uRow.skipReason = lc.reason;
            // Ön tarama spread/ince-defter engeli radarda ve sayaçta görünür, JEV karar geçmişini doldurmaz.
            const quietPre = lc.reason === 'SPARTACUS_SPREAD_TOO_WIDE' || lc.reason === 'SPARTACUS_THIN_BOOK';
            block(lc.reason, quietPre ? null : sym, lc);
            continue;
          }
        }
        const frames = await fetchFrames(sym).catch(() => null);
        const ev = evaluateCandidate({ sym, frames, ticker: item, cfg });
        const pxNow = finite(ev?.best?.px) || finite(item?.lastPrice) || finite(book?.bid);
        const liq0 = typeof liquidationsOf === 'function' ? await Promise.resolve(liquidationsOf(sym, pxNow)).catch(() => null) : null;
        // R2544.222 FIX: ilk 6 coin + kurulum çıkan her coin için 60sn önbellekli Binance Türev (OI/Funding/Taker/TopL/S)
        // + anlık in-memory L2 & 24s Likidasyon her taramada canlı beslenir; lastChart asla türevsiz ezilmez!
        const deriv0 = (ev.ok || idx < 6) ? await getDerivCached(sym) : (derivCache.get(sym)?.val || null);
        const micro0 = ev.ok ? null : snapMicro0;
        if (ev?.humanChart) {
          uRow.formations = (ev.humanChart.formations || []).length;
          const chartRec = {
            sym, at: clock(), tier: uRow.tier, rank: uRow.rank,
            side: ev.ok ? ev.best.side : null, setup: ev.ok ? ev.best.setup : null,
            skipReason: ev.ok ? null : (ev.skipReason || 'KURULUM_BEKLENIYOR'),
            humanChart: ev.humanChart, derivatives: deriv0, micro: micro0, liq: liq0
          };
          chartsBySym.set(sym, chartRec);
          if (!lastChart || ev.ok || (idx === 0 && !lastChart.setup)) lastChart = chartRec;
        }
        if (!ev.ok) { uRow.skipReason = ev?.skipReason || ev?.reason || 'KURULUM_BEKLENIYOR'; continue; }
        telemetry.setupsFound++;
        const cand = ev.best;
        const rejKey = sym + ':' + cand.side;
        // R2544.225 FIX: JEV/Kurul reddi sonrası 15 dk aynı coin+yöne tekrar sorma (PNUT 4 kez üst üste sorulup -7.14$ zarar yazmıştı!)
        if (clock() - (rejectCooldown.get(rejKey) || 0) < cfg.cooldownMin * 60e3) {
          uRow.skipReason = 'RET_SOGUMA';
          block('SPARTACUS_REJECT_COOLDOWN', null, { sym, side: cand.side, setup: cand.setup });
          continue;
        }
        uRow.setup = cand.setup; uRow.side = cand.side; uRow.skipReason = null;

        // Çark 3: Goxel 9-ekran + Mikroyapı + Likidasyon kalkanı
        let gx = null;
        if (typeof goxelCheck === 'function') {
          try { const g = await goxelCheck(sym); telemetry.goxelChecks++; gx = cand.side === 'LONG' ? g?.L : g?.S; } catch {}
        }
        if (gx && gx.checked === true && ((gx.against ?? 0) >= 3 || (gx.ok === false && (gx.big ?? 0) >= 1))) {
          uRow.skipReason = 'GOXEL_KARSI';
          block('SPARTACUS_GOXEL_OPPOSED', sym, { side: cand.side, against: gx.against, big: gx.big }); continue;
        }
        const deriv = deriv0 || await getDerivCached(sym);
        const micro = typeof microstructureOf === 'function' ? await Promise.resolve(microstructureOf(sym, cand.side, deriv)).catch(() => null) : null;
        if (String(micro?.state || '').toUpperCase() === 'TRAP_RISK_HIGH') {
          uRow.skipReason = 'L2_TUZAK';
          block('SPARTACUS_MICRO_TRAP', sym, { side: cand.side, state: micro.state, why: micro.trapReason || null }); continue;
        }
        const liq = liq0 || (typeof liquidationsOf === 'function' ? await Promise.resolve(liquidationsOf(sym, cand.px)).catch(() => null) : null);
        const fullChartRec = { sym, at: clock(), tier: uRow.tier, rank: uRow.rank, side: cand.side, setup: cand.setup, skipReason: null, humanChart: cand.humanChart, derivatives: deriv, micro, liq };
        chartsBySym.set(sym, fullChartRec);
        lastChart = fullChartRec;

        // Çark 5: Ücretsiz kurul oyu — tüm sağlıklı & tutarlı modeller masada!
        let comm = null;
        if (cfg.committeeEnabled && typeof committeeVote === 'function') {
          try {
            telemetry.committeeCalls++;
            comm = await committeeVote({ sym, cand, gx, micro, liq, derivatives: deriv });
            if (comm) lastCommittee = { at: clock(), sym, side: cand.side, setup: cand.setup, ...comm };
          } catch {}
        }
        // R2544.221 Kurul Oybirliği Kalkanı: en az 3 sağlıklı model oy verip 0 ONAY / hepsi RED derse JEV çağrılmadan elenir!
        if (cfg.committeeEnabled && comm && (comm.voters || 0) >= 3 && (comm.approve || 0) === 0 && (comm.reject || 0) >= 3) {
          uRow.skipReason = 'KURUL_RET';
          rejectCooldown.set(rejKey, clock());
          block('SPARTACUS_COMMITTEE_UNANIMOUS_REJECT', sym, { side: cand.side, setup: cand.setup, voters: comm.voters, reject: comm.reject });
          continue;
        }

        // Çark 7: JEV Ana Beyin Son Kararı + TypeSafe p(+1R) Beklenen Değer Kapısı!
        let jev = null, evInfo = null, entryStyle = cfg.entryMode, levWant = cfg.leverage;
        if (cfg.jevEnabled && typeof jevEntry === 'function') {
          telemetry.jevCalls++;
          const brainCtx = brain.jevContext(sym, cand.side, cand.setup);
          const kbSlice = knowledge.entries.slice(0, 6);
          try {
            jev = await jevEntry({
              sym, candidate: cand, book, goxel: gx, microstructure: micro, liquidations: liq, derivatives: deriv,
              committee: comm, brain: brainCtx, knowledge: kbSlice,
              userSettings: { marginQuote: cfg.marginQuote, leverage: cfg.leverage, entryMode: cfg.entryMode },
              evCalibration: { winR: EV_WIN_R, minEvR: cfg.evMinR, minConfidence: cfg.jevConfMin }
            });
          } catch (e) { jev = { ok: false, reason: String(e?.message || e).slice(0, 100) }; }
          if (jev && jev.ok) {
            telemetry.jevOk++;
            const p1R = finite(jev.p1R), jevConf = finite(jev.confidence);
            if (jev.entryStyle === 'MARKET_NOW' || jev.entryStyle === 'SMART_LIMIT') entryStyle = jev.entryStyle;
            if (finite(jev.leverage) >= 1 && finite(jev.leverage) <= cfg.leverage) levWant = finite(jev.leverage);
            const feeRt = entryStyle === 'SMART_LIMIT' ? 0.0006 : 0.0012;
            const feeR = cand.stopPct > 0 ? feeRt / cand.stopPct : 0.1;
            const evR = p1R !== null ? r4(p1R * EV_WIN_R - (1 - p1R) - feeR) : null;
            evInfo = { p1R: p1R !== null ? r4(p1R) : null, confidence: jevConf !== null ? r4(jevConf) : null, feeR: r4(feeR), evR };
            lastJevVerdict = { at: clock(), sym, side: cand.side, setup: cand.setup, decision: jev.decision, entryStyle: jev.entryStyle, p1R: evInfo.p1R, evR: evInfo.evR, confidence: evInfo.confidence, reason: jev.reason || null };
            if (jev.decision === 'REJECT') {
              telemetry.jevRejects++; uRow.skipReason = 'JEV_RET';
              rejectCooldown.set(rejKey, clock());
              block('SPARTACUS_JEV_REJECTED', sym, { side: cand.side, setup: cand.setup, p1R: evInfo.p1R, evR: evInfo.evR, why: jev.reason || null });
              continue;
            }
            const evFail = evR !== null && evR < cfg.evMinR;
            const confFail = jevConf !== null && jevConf < cfg.jevConfMin;
            if (evFail || confFail) {
              uRow.skipReason = 'NEGATIF_EV';
              telemetry.evGate[evFail && confFail ? 'both' : evFail ? 'evOnly' : 'confidenceOnly']++;
              Object.assign(lastJevVerdict, { evFail, confFail });
              block('SPARTACUS_NEGATIVE_EV', sym, {
                side: cand.side, setup: cand.setup, ...evInfo, evFail, confFail,
                minEv: cfg.evMinR, minConfidence: cfg.jevConfMin
              });
              continue;
            }
            telemetry.evGate.passed++;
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
          pushDecision({ at: clock(), sym, side: cand.side, setup: cand.setup, action: 'SHADOW_SIGNAL', score: cand.score, p1R: evInfo?.p1R ?? null, evR: evInfo?.evR ?? null, jev: jev?.decision || 'NO_JEV', reason: (!enabledNow(cfg) ? 'ANAHTAR_KAPALI' : 'IZIN_YOK') + (cand.entryReasonTr ? ' • ' + cand.entryReasonTr : '') });
          continue;
        }
        // R2544.221 EMİR ÖNCESİ TAZE FİYAT & 30 SN KAYMA KALKANI: Kurul+JEV beklerken fiyat kaçtıysa veya yapı bozulduysa İPTAL!
        const freshBook = typeof fetchBook === 'function' ? await fetchBook(sym, { fresh: true }).catch(() => null) : null;
        const bookFresh = freshBook && freshBook.bid > 0 && freshBook.ask > 0;
        const bNow = bookFresh ? freshBook : (book || { bid: cand.px, ask: cand.px });
        let driftBps = null;
        if (bookFresh && cand.px > 0) {
          const L = cand.side === 'LONG';
          const freshPx = L ? freshBook.ask : freshBook.bid;
          driftBps = r2((L ? (freshPx - cand.px) / cand.px : (cand.px - freshPx) / cand.px) * 1e4);
          const maxChase = finite(cfg.maxDriftBps) ?? DEFAULT_CFG.maxDriftBps;
          const adversePct = L ? (cand.px - freshPx) / cand.px : (freshPx - cand.px) / cand.px;
          if (driftBps > maxChase || adversePct > cand.stopPct * 0.40) {
            uRow.skipReason = 'FIYAT_KAYDI';
            block('SPARTACUS_PRICE_DRIFT_STALE', sym, { side: cand.side, setup: cand.setup, scanPx: cand.px, freshPx, driftBps, adversePct: r4(adversePct) });
            continue;
          }
        }
        const orderMicro = bookFresh && typeof microstructureOf === 'function'
          ? await Promise.resolve(microstructureOf(sym, cand.side, deriv)).catch(() => null)
          : null;
        await openLot({ cand, book: bNow, l2DepthUsd: orderMicro?.l2DepthUsd, goxel: gx, micro, liq, derivatives: deriv, committee: comm, jev, evInfo, driftBps, entryStyle, leverageWant: levWant });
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
    const volCnt = lastUniverse.filter(x => x.tier === 'VOLATIL').length;
    const healthyModels = commTable?.healthy ?? 0;
    const totalModels = commTable?.total ?? 0;
    const gears = [
      { id: 'EVREN', ad: 'Top 6 + Aday + Volatil & Likidite', ok: telemetry.scans > 0 || cfg.enabled, ozet: `Top 6 (${top6Cnt}) + Aday (${adayCnt}) + Volatil (${volCnt}) • tarama ${telemetry.scans} • spread ≤ ${cfg.maxSpreadBps} bps` },
      { id: 'SMC', ad: 'Kırılım-Test • Gerçek SFP • OB/FVG/Fibo', ok: true, ozet: `LONG ${cfg.longEnabled ? 'AÇIK' : 'KAPALI'} • SHORT ${cfg.shortEnabled ? 'AÇIK' : 'KAPALI'} • duvar ≥ ${cfg.minLiqRoomR ?? 1.5}R • kurulum ${telemetry.setupsFound}` },
      { id: 'MIKRO', ad: 'Goxel 9-Ekran • L2 Tuzak • OI/Funding', ok: true, ozet: `Goxel ${telemetry.goxelChecks} okuma • tuzak/karşı engel ${(telemetry.blocked.SPARTACUS_GOXEL_OPPOSED || 0) + (telemetry.blocked.SPARTACUS_MICRO_TRAP || 0)}` },
      { id: 'KURUL', ad: 'Ücretsiz Model Masası', ok: cfg.committeeEnabled && (healthyModels > 0 || totalModels === 0), ozet: cfg.committeeEnabled ? `masada ${healthyModels}/${totalModels} sağlıklı • oy turu ${telemetry.committeeCalls} • oybirliği ret ${telemetry.blocked.SPARTACUS_COMMITTEE_UNANIMOUS_REJECT || 0}` : 'kapalı' },
      { id: 'GITHUB', ad: 'GitHub Bilgi Süzgeci', ok: knowledge.usable > 0, ozet: `${knowledge.usable} aktif kural (${knowledge.filteredStubs} boş kırıntı elendi)` },
      { id: 'JEV', ad: 'JEV Komutanı & EV Olasılık Kapısı', ok: cfg.jevEnabled && (jevSt?.ok !== false) && (telemetry.jevCalls === 0 || telemetry.jevOk > 0), ozet: cfg.jevEnabled ? `çağrı ${telemetry.jevCalls} • ret ${telemetry.jevRejects} • EV engel ${telemetry.blocked.SPARTACUS_NEGATIVE_EV || 0}` : 'kapalı' },
      { id: 'KAR', ad: 'Taze Fiyat • Oto Kısmi Kâr • Stop', ok: true, ozet: `${cfg.entryMode === 'SMART_LIMIT' ? 'Akıllı Limit' : 'Piyasa'} • kayma iptal ${telemetry.blocked.SPARTACUS_PRICE_DRIFT_STALE || 0} • stop ${telemetry.stopMoves} • kısmi ${telemetry.partialTps}` },
      { id: 'BEYIN', ad: 'Kalıcı Otopsi Beyni', ok: true, ozet: `${allDig.total.n} Spartacus dersi • geçmiş arşiv ${allDig.legacy.top3 + allDig.legacy.zirve5 + allDig.legacy.anlik} ders` }
    ];
    const jevQuote = !cfg.jevEnabled ? 'JEV komuta yetkisi kapalı — yalnız deterministik kurallar devrede.'
      : lots.size > 0 ? `Savaş alanında ${lots.size} açık pozisyon var — her 60 sn izliyorum, kârı koruyorum, bozulanı keserim.`
      : lastJevVerdict?.evFail || lastJevVerdict?.confFail ? `Son hüküm: ${lastJevVerdict.sym} ${lastJevVerdict.side} JEV onayından sonra giriş kapısında elendi.`
      : lastJevVerdict?.decision === 'APPROVE' ? `Son hüküm: ${lastJevVerdict.sym} ${lastJevVerdict.side} JEV onayı giriş kapısını geçti (${lastJevVerdict.entryStyle}).`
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
      evCalibration: { winR: EV_WIN_R, minEvR: cfg.evMinR, minConfidence: cfg.jevConfMin },
      gears, agents,
      universe: lastUniverse,
      lastChart,
      chartsBySym: Object.fromEntries([...chartsBySym.entries()].slice(0, 18)),
      committeeTable: { ...(commTable || { healthy: 0, total: 0, models: [] }), lastVote: lastCommittee },
      jevLive: { ...(jevSt || {}), quote: jevQuote, lastVerdict: lastJevVerdict, calls: telemetry.jevCalls, okCalls: telemetry.jevOk, rejects: telemetry.jevRejects },
      knowledge: { total: knowledge.total, usable: knowledge.usable, filteredStubs: knowledge.filteredStubs },
      telemetry: { ...telemetry, minutes: r2((now - telemetry.startedAt) / 60000) },
      open: [...lots.values()].map(l => ({
        id: l.id, mode: l.mode, sym: l.sym, side: l.side, setup: l.setup, fillType: l.fillType,
        openedAt: l.openedAt, entry: l.entryPrice, curPx: l.curPx,
        initialStop: l.initialStopPx ?? l.stopPx, stop: l.stopPx, target: l.targetPx,
        nextLiqPx: l.nextLiqPx ?? null, nextLiqR: l.nextLiqR ?? null,
        qty: l.qty, origQty: l.origQty || l.qty, leverage: l.leverage, marginQuote: l.marginQuote, slPct: l.slPct,
        sec: Math.round((now - l.openedAt) / 100) / 10, pnlPct: r2((l.curPct || 0) * 100),
        pnlR: r2((l.curPct || 0) / (l.slPct || 0.01)), mfeR: r2((l.bestPct || 0) / (l.slPct || 0.01)),
        maeR: r2((l.worstPct || 0) / (l.slPct || 0.01)),
        slippageBps: l.slippageBps, driftBps: l.driftBps ?? null, spreadBps: l.spreadBps ?? null,
        p1R: l.p1R ?? null, evR: l.evR ?? null, jevConf: l.jevConf ?? null,
        committeeSummary: l.committeeSummary || null, microState: l.microState || null,
        oiDelta5m: l.oiDelta5m ?? null, fundingPct: l.fundingPct ?? null,
        entryReasonTr: l.entryReasonTr || null,
        stopPhase: l.stopPhase, stopMoves: l.stopMoves, partialDone: l.partialDone,
        stopHistory: Array.isArray(l.stopHistory) ? l.stopHistory.slice(-4) : [],
        jevManageLog: Array.isArray(l.jevManageLog) ? l.jevManageLog.slice(-4) : [],
        lastJev: l.lastJev, stopOnExchange: l.stopAlgoId !== null
      })),
      recentTrades: brain.all().slice(-15).reverse(),
      stats: { TEST: testDig.total, LIVE: liveDig.total, ALL: allDig.total },
      legacy: allDig.legacy,
      bySide: allDig.bySide, bySetup: allDig.bySetup, byExit: allDig.byExit,
      recentAutopsies: allDig.recentAutopsies, recentDecisions: recentDecisions.slice(-15).reverse(),
      brainAdvisories: brain.buildAdvisories(),
      archiveSummary: brain.archiveSummary(),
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
