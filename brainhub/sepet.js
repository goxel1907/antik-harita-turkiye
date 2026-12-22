'use strict';
// R2544.275 SEPET — GÖRELİ GÜÇ ÇİFTİ (kullanıcı 08.12: "yap Alpha101 ve GTJA191", "test yap o zaman sistemde canlı testi başlat";
// kararlar: hat başına 2 lot = 1 AL + 1 SAT, bacak 40 $ × 10x).
// Tek coinde yön tahmin etmez: kullanıcının oyun alanındaki coinleri BİRBİRİNE göre sıralar (kullanıcı 08.12: "biz top 3 ve top 6 ve top 3'e aday
// coinlere oynuyoruz, ETH nedir"). Bacaklar YALNIZ SPARTACUS'un o anki Top 6 (Top 3 dahil) + ADAY listesinden seçilir. Öğrenme (IC) aynı aileden:
// bu liste + 24 sa en çok yükselen 30 likit coin (hacim ≥ 15 M $). BTCUSDT yalnız GTJA kıyas endeksi; bacak olmaz.
// Gözlem: temel 16 + Qlib158 (158) + Alpha101 (100) + GTJA191 (184) = 458. Her dakika her gözlemin BİLGİ KATSAYISI (IC) ölçülür:
// gözlem sırası ↔ 5/15/60 dk sonraki getiri sırası (Spearman). ÖĞRENEN puan: son 3 saatin 15 dk IC ortalaması |≥ 0,03| ve işaret
// tutarlılığı ≥ %60 olan gözlemler ağırlık alır (yalnız GEÇMİŞ IC; ileriye bakma yok). En az 30 IC ölçümü yoksa işlem yok (ISINIYOR).
// 15 dakikada bir (:00 :15 :30 :45 kapanışı): puanı en yüksek coin AL, en düşük coin SAT. Aynı kalan bacak tutulur (ücret yok),
// değişen bacak kapanır, yenisi açılır. Bir bacak açılamazsa diğeri de kapatılır (çıplak yön bahsi yok).
// Yürütme: anlik-yurutucu (TEST = kâğıt borsa, CANLI = Binance, AYNI çağrılar). TEST/CANLI anahtarları kullanıcıda (Office SEPET kartı), varsayılan KAPALI.
// Koruma: borsada %3 stop (15 dk'lık olağan hareketin çok dışında; 10x'te tasfiye ~%9, stop önce gelir). Hedef emri %50 uzakta (fiilen yok).
// 6 saatlik süre sınırı yalnız emniyet (motor durursa). Gölge karne (dakika kapanışı, kayma yok) TEST'ten AYRI ve etiketli tutulur.
// R2544.277 CANLI ZARAR SINIRI (kullanıcı 08.12: "-30 dolar zararda kendisi dursun, teste geçsin"): CANLI açıldığı andan (liveAt) beri
// R2544.279 JEV'Lİ MOD (kullanıcı 09.12: "jevi devreye sok, yazı tura yerine veri ile dene, anlık verilerde önemli"): exec.jev açıkken her 15 dk JEV,
// oyun alanındaki coinlerin anlık verisini + ileriye dönük ölçülmüş ilişkileri + karneleri görür ve AL/SAT/HİÇBİRİ seçer; kural yalnız gölgede ölçülür.
// JEV cevap veremezse yeni bacak açılmaz (kural/yazı-tura devreye girmez); açık bacaklar borsadaki stopla korunur.
// KARŞILAŞTIRMALI ÖĞRENME (kullanıcı 09.12: "kendi kararı ve jev kararlarını tutsun, karşılaştırıp nedenleri ile öğrensin, jeve benzersiz iletsin, 46 kB aşılmasın"):
// her tur JEV'in ve kuralın seçimi aynı dakika kapanış fiyatlarıyla (15 dk, iki bacak ücret dahil) karşılaştırılır; kazananın seçtiği coinlerin o anki
// verisi ile kaybedeninki arasındaki fark (neden) birikir; özet + son 5 belirgin tur JEV'e kısa ve tekrarsız gider (data\sepet\kiyas.json).
// kapanan CANLI bacakların ücret dahil neti + açık CANLI bacakların anlık K/Z'si (tahmini giriş/çıkış ücreti dahil) ≤ -sınır olunca:
// CANLI bacaklar piyasa emriyle kapanır, SEPET CANLI anahtarı kapanır (TEST açık), sistem TEST'e döner ve TEST yeniden başlar. 5 sn'de bir kontrol.
const fs = require('fs'), path = require('path');
const QL = require('./qlib158'), AM = require('./alfa-motoru');

const SEPET_VERSION = 'R2544.284-SEPET';
const NG = 30, MIN_QV = 15e6, H = [5, 15, 60], REB = 15, PANEL_T = 300, SL_PCT = 0.03, TP_PCT = 0.5, MAX_MS = 6 * 3600e3, FEE = 0.0005;
const W_MIN_N = 30, W_MIN_IC = 0.03, W_MIN_CONS = 0.6, W_WINDOW_MIN = 180;
const BASE = ['GETIRI_1DK', 'GETIRI_5DK', 'GETIRI_15DK', 'GETIRI_60DK', 'AKIS_1DK', 'AKIS_5DK', 'AKIS_15DK', 'HACIM_PATLAMASI', 'SIKISMA', 'GUNLUK_KONUM',
  'FONLAMA_GUNLUK', 'LIKIDASYON_NET_5DK', 'ACIK_POZISYON_15DK', 'DEFTER_DENGESIZLIGI', 'OYNAKLIK_60DK', 'DEGISIM_24S'];
const DEFAULT_CFG = { enabled: true, exec: { test: false, live: false, gate: 'SEPET', marginQuote: 40, leverage: 10, maxLeverage: 10, maxPositions: 2, liveLossLimitUsd: 30, liveAt: null, lossHitAt: null, lossHitUsd: null, jev: true } };
const finite = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const r4 = v => (Number.isFinite(v) ? Number(v.toFixed(4)) : null);

function cfgPath(root) { return path.join(root, 'config', 'sepet.json'); }
function readConfig(root) {
  let raw = {}; try { raw = JSON.parse(fs.readFileSync(cfgPath(root), 'utf8')) || {}; } catch {}
  const e = raw.exec && typeof raw.exec === 'object' ? raw.exec : {};
  // R2544.284 (kullanıcı 09.12: tek çatı SPARTACUS): SEPET artık SPARTACUS'un ajanıdır; kendi TEST/CANLI emri ve kendi JEV çağrısı yoktur.
  // Anahtarlar dosyada açık kalmış olsa da kapalı okunur; emirleri yalnız SPARTACUS açar.
  return { enabled: raw.enabled !== false, ajan: true, exec: { ...DEFAULT_CFG.exec, ...e, gate: 'SEPET', maxPositions: 2,
    test: false, live: false, marginQuote: finite(e.marginQuote) ?? DEFAULT_CFG.exec.marginQuote,
    leverage: Math.max(10, Math.min(25, finite(e.leverage) ?? 10)), maxLeverage: Math.max(10, Math.min(25, finite(e.leverage) ?? 10)),
    liveLossLimitUsd: Math.max(5, Math.min(1000, finite(e.liveLossLimitUsd) ?? DEFAULT_CFG.exec.liveLossLimitUsd)), jev: false } };
}
function writeConfig(root, patch = {}) {
  const cur = readConfig(root), next = { enabled: typeof patch.enabled === 'boolean' ? patch.enabled : cur.enabled, exec: { ...cur.exec, ...(patch.exec || {}) } };
  next.exec.gate = 'SEPET'; next.exec.maxPositions = 2; next.exec.maxLeverage = next.exec.leverage;
  const f = cfgPath(root); fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f + '.tmp', JSON.stringify(next, null, 2)); fs.renameSync(f + '.tmp', f);
  return readConfig(root);
}

// ---- saf yardımcılar (sınanır) ----
function ranks(v) { const idx = v.map((x, i) => [x, i]).sort((a, b) => a[0] - b[0]); const r = new Array(v.length); idx.forEach(([, i], k) => { r[i] = k; }); return r; }
function spearman(x, y) { const n = x.length; if (n < 15) return null; const a = ranks(x), b = ranks(y), m = (n - 1) / 2; let sxy = 0, sxx = 0, syy = 0;
  for (let i = 0; i < n; i++) { sxy += (a[i] - m) * (b[i] - m); sxx += (a[i] - m) ** 2; syy += (b[i] - m) ** 2; } return sxx && syy ? sxy / Math.sqrt(sxx * syy) : null; }
// ağırlık: son 3 saatin 15 dk IC'si; en az 30 ölçüm, |ort| ≥ 0,03, işaret tutarlılığı ≥ %60
function learnWeights(icByFeature, nowT) {
  return icByFeature.map(a => { const w = (a || []).filter(x => x.t >= nowT - W_WINDOW_MIN * 60000); if (w.length < W_MIN_N) return 0;
    const m = w.reduce((s, x) => s + x.v, 0) / w.length, pos = w.filter(x => x.v > 0).length / w.length;
    return Math.abs(m) >= W_MIN_IC && (pos >= W_MIN_CONS || pos <= 1 - W_MIN_CONS) ? m : 0; });
}
// puan: ağırlıklı yüzdelik sıra toplamı (her gözlemde en az 15 coin değeri olmalı)
function scoreSnap(snap, w) {
  if (!w.some(x => x !== 0)) return null; const list = [...snap.keys()], sc = new Map(list.map(s => [s, 0]));
  for (let k = 0; k < w.length; k++) { if (!w[k]) continue; const have = list.filter(s => Number.isFinite(snap.get(s).f[k])); if (have.length < 15) continue;
    const rk = ranks(have.map(s => snap.get(s).f[k])); have.forEach((s, i) => sc.set(s, sc.get(s) + w[k] * (rk[i] / (have.length - 1) - 0.5))); }
  return sc;
}
// çift seçimi: en yüksek puan AL, en düşük puan SAT; meşgul coin (başka hattın açık lotu) atlanır, sıradaki alınır
// allowed: oyun alanı (SPARTACUS Top 6 + ADAY); boşsa çift yok
function pickPair(sc, isBusy = () => false, allowed = null) {
  if (!sc || sc.size < 12) return null; const ok = s => !allowed || allowed.has(s);
  const arr = [...sc.entries()].filter(([s, v]) => Number.isFinite(v) && ok(s)).sort((a, b) => b[1] - a[1]);
  const long = arr.find(([s]) => !isBusy(s)), short = [...arr].reverse().find(([s]) => !isBusy(s) && (!long || s !== long[0]));
  if (!long || !short || long[1] <= short[1]) return null;
  return { long: { sym: long[0], score: r4(long[1]) }, short: { sym: short[0], score: r4(short[1]) } };
}
// R2544.275 SEPET dersi: ana beynin ders biçimi + SEPET alanları; R = net / (lot × stop mesafesi)
const SEPET_XT = { HEDEF: 'TOP3_TAKE_PROFIT', STOP: 'TOP3_STOP', SURE: 'TOP3_TIME_EXIT', BORSA: 'TOP3_STOP_OR_EXTERNAL', STOP_KONAMADI: 'TOP3_SYSTEM_CLOSE', SEPET_YENILEME: 'TOP3_SYSTEM_CLOSE', SEPET_TEK_BACAK: 'TOP3_SYSTEM_CLOSE' };
function buildSepetLesson(rec, buildLesson) { const notional = (finite(rec.marginQuote) || 0) * (finite(rec.leverage) || 0), risk = notional * (finite(rec.slPct) || SL_PCT);
  const lot = { id: 'sepet-' + rec.id, symbol: rec.sym, side: rec.side, rule: 'SEPET_' + String(rec.variant || '').slice(0, 60), mode: rec.mode, entryPrice: rec.entry, exitPrice: rec.exit, stopPct: finite(rec.slPct), tpPrice: finite(rec.tpPx), openedAt: rec.openedAt, closedAt: rec.closedAt };
  return { ...buildLesson(lot, { netPnl: rec.netUsd, rMultiple: risk > 0 ? Number((rec.netUsd / risk).toFixed(3)) : null, exitType: SEPET_XT[rec.why] || 'TOP3_SYSTEM_CLOSE' }, null),
    lane: 'SEPET', variant: rec.variant, gate: rec.gate, leverage: rec.leverage, marginQuote: rec.marginQuote, feeUsd: rec.feeUsd, why: rec.why, sec: rec.sec, screenFacts: rec.facts || null }; }

function createSepet({ root, executor = null, isBusy = () => false, arena = () => [], onLossLimit = null, jevDecide = null, journal = () => {}, log = () => {}, clock = () => Date.now(),
  fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, dataDir = null, autoTimers = true } = {}) {
  const ALFA = AM.loadFormulas(), FN = [...BASE, ...QL.NAMES.map(n => 'Q_' + n), ...ALFA.list.map(x => x.name)], NF = FN.length, NQ = BASE.length + QL.NAMES.length;
  const dir = dataDir || path.join(root, 'data', 'sepet'); try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  const F = 'https://fapi.binance.com', MWS = 'wss://fstream.binance.com/market/ws', PWS = 'wss://fstream.binance.com/public/ws';
  const tick = new Map(), mark = new Map(), ivH = new Map(), KL = new Map(), liq = new Map(), oi = new Map(), book = new Map(), snaps = new Map(), ic = {};
  let syms = [], mws = null, pws = null, rid = 1, timers = [], started = false, lastError = null, alfaMs = null, alfaDolu = null, gapFilled = 0, lastMinute = null, icDay = null;
  let lastW = null, lastPick = null, lastReb = null, rebBusy = false, cross = new Set(), lastArena = [], lastSira = [];
  let arenaRows = new Map(), lastJev = null; const jevStats = { calls: 0, ok: 0, fail: 0, costUsd: 0 };
  const arenaNow = () => { try { const a = arena(), rows = new Map(); lastArena = (Array.isArray(a) ? a : []).map(x => { const sym = String((x && typeof x === 'object' ? x.sym : x) || '').toUpperCase(); if (x && typeof x === 'object') rows.set(sym, { tier: x.tier || null, rank: finite(x.rank), approach: x.approach || null, velocity: finite(x.velocity), shortGainPct: finite(x.shortGainPct), rankJump: finite(x.rankJump), ignitionScore: finite(x.ignitionScore), volM: finite(x.volM) }); return sym; })
    .filter(x => /^[A-Z0-9]{1,28}USDT$/.test(x) && x !== 'BTCUSDT'); arenaRows = rows; } catch (e) { err('arena', e); } return lastArena; };
  const golge = { pos: null, px: null, recs: [] }; // gölge çift (dakika kapanışı; TEST'ten ayrı)
  const j = async u => (await fetchImpl(u)).json();
  const fin = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
  const err = (w, e) => { lastError = w + ': ' + String(e?.message || e).slice(0, 120); };
  const icFile = t => path.join(dir, 'ic-' + new Date(t).toISOString().slice(0, 10) + '.jsonl');

  // ---- veri akışı ----
  function msend(ws, m, p) { if (ws && ws.readyState === 1) for (let i = 0; i < p.length; i += 50) ws.send(JSON.stringify({ method: m, params: p.slice(i, i + 50), id: rid++ })); }
  function onKline(sym, k) { const r = KL.get(sym) || []; const bar = { t: +k.t, o: +k.o, h: +k.h, l: +k.l, c: +k.c, v: +k.v, q: +k.q, V: +k.V };
    if (!r.length || r[r.length - 1].t < bar.t) { const gap = r.length && bar.t - r[r.length - 1].t > 60000; r.push(bar); while (r.length > 400) r.shift(); KL.set(sym, r); if (gap) fillGap(sym); } }
  function onMarket(d) {
    if (Array.isArray(d)) { for (const x of d) { if (x.e === '24hrTicker') tick.set(x.s, { P: fin(x.P), q: fin(x.q), h: fin(x.h), l: fin(x.l) }); else if (x.e === 'markPriceUpdate') { const mp = fin(x.p); mark.set(x.s, { r: fin(x.r), p: mp });
      if (mp > 0 && executor && executor.hasOpen(x.s)) executor.onPrice(x.s, mp, mp); } } return; } // R2544.276: açık bacağın anlık fiyatı ve K/Z'si (saniyede bir işaret fiyatı)
    if (d && d.e === 'kline' && d.k && d.k.x) onKline(d.s, d.k);
    else if (d && d.e === 'forceOrder' && d.o) { const o = d.o, usd = (+o.ap || +o.p) * (+o.z || +o.q); if (usd > 0) { const a = liq.get(o.s) || []; a.push([clock(), o.S === 'BUY' ? usd : -usd]); while (a.length && a[0][0] < clock() - 300e3) a.shift(); liq.set(o.s, a); } }
  }
  function onBook(d) { if (d && d.e === 'depthUpdate') { let b = 0, a = 0; for (const [p, q] of d.b || []) b += p * q; for (const [p, q] of d.a || []) a += p * q; if (b + a > 0) book.set(d.s, (b - a) / (b + a)); } }
  function mconnect() { if (!WebSocketImpl) return; try { mws = new WebSocketImpl(MWS); } catch (e) { err('ws', e); return; }
    mws.onopen = () => msend(mws, 'SUBSCRIBE', ['!ticker@arr', '!markPrice@arr@1s', '!forceOrder@arr', ...syms.map(s => s.toLowerCase() + '@kline_1m')]);
    mws.onmessage = ev => { let d; try { d = JSON.parse(ev.data); } catch { return; } onMarket(d); };
    mws.onerror = () => {}; mws.onclose = () => { if (started) setTimeout(mconnect, 1500); }; }
  function pconnect() { if (!WebSocketImpl) return; try { pws = new WebSocketImpl(PWS); } catch (e) { err('ws', e); return; }
    pws.onopen = () => msend(pws, 'SUBSCRIBE', syms.map(s => s.toLowerCase() + '@depth5@500ms'));
    pws.onmessage = ev => { let d; try { d = JSON.parse(ev.data); } catch { return; } onBook(d); };
    pws.onerror = () => {}; pws.onclose = () => { if (started) setTimeout(pconnect, 2000); }; }
  const gapBusy = new Set();
  async function fillGap(s) { if (gapBusy.has(s)) return; gapBusy.add(s);
    try { const a = await j(`${F}/fapi/v1/klines?symbol=${s}&interval=1m&limit=60`); if (Array.isArray(a)) { const r = KL.get(s) || [], have = new Set(r.map(b => b.t)), lastClosed = Math.floor(clock() / 60000) * 60000 - 60000; let n = 0;
      for (const k of a) { const t = +k[0]; if (t > lastClosed || have.has(t)) continue; r.push({ t, o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7], V: +k[9] }); n++; }
      if (n) { r.sort((x, y) => x.t - y.t); while (r.length > 400) r.shift(); KL.set(s, r); gapFilled += n; } } } catch (e) { err('gap', e); } finally { gapBusy.delete(s); } }
  async function universe() {
    const t = await j(F + '/fapi/v1/ticker/24hr'); try { const fi = await j(F + '/fapi/v1/fundingInfo'); for (const x of fi) ivH.set(x.symbol, Number(x.fundingIntervalHours) || 8); } catch {}
    // oyun alanı: SPARTACUS Top 6 + ADAY ∪ 24 sa en çok yükselen 30 likit coin (hacmi büyük ama yerinde sayan ETH/BTC gibi coinler girmez)
    const gain = (Array.isArray(t) ? t : []).filter(x => /USDT$/.test(x.symbol) && !/^(USDC|FDUSD|BUSD|TUSD|BTC|ETH)USDT$/.test(x.symbol) && Number(x.quoteVolume) >= MIN_QV && Number(x.priceChangePercent) > 0)
      .sort((a, b) => Number(b.priceChangePercent) - Number(a.priceChangePercent)).slice(0, NG).map(x => x.symbol);
    const want = [...new Set([...arenaNow(), ...gain])]; cross = new Set(want);
    const next = [...want, 'BTCUSDT']; // BTC yalnız GTJA kıyas endeksi (kesit dışında)
    const add = next.filter(s => !syms.includes(s)), drop = syms.filter(s => !next.includes(s) && !(executor && executor.list().some(l => l.sym === s)));
    if (drop.length) { msend(mws, 'UNSUBSCRIBE', drop.map(s => s.toLowerCase() + '@kline_1m')); msend(pws, 'UNSUBSCRIBE', drop.map(s => s.toLowerCase() + '@depth5@500ms')); for (const s of drop) { KL.delete(s); book.delete(s); oi.delete(s); } }
    syms = [...new Set([...syms.filter(s => !drop.includes(s)), ...next])];
    for (const s of add) { try { const a = await j(`${F}/fapi/v1/klines?symbol=${s}&interval=1m&limit=331`); if (Array.isArray(a)) KL.set(s, a.slice(0, -1).map(k => ({ t: +k[0], o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[5], q: +k[7], V: +k[9] }))); } catch {} }
    if (add.length) { msend(mws, 'SUBSCRIBE', add.map(s => s.toLowerCase() + '@kline_1m')); msend(pws, 'SUBSCRIBE', add.map(s => s.toLowerCase() + '@depth5@500ms')); log('SEPET evren ' + syms.length); }
  }
  async function pollOI() { for (const s of syms) { try { const x = await j(`${F}/fapi/v1/openInterest?symbol=${s}`); const v = Number(x.openInterest); if (v > 0) { const a = oi.get(s) || []; a.push([clock(), v]); while (a.length > 8) a.shift(); oi.set(s, a); } } catch {} } }

  // ---- gözlemler ----
  const lr = (a, b) => (a > 0 && b > 0 ? Math.log(b / a) * 1e4 : null);
  function feats(s, r) {
    const L = r.length, c = r[L - 1].c; if (L < 62) return null;
    const tiN = n => { let v = 0, V = 0; for (let i = L - n; i < L; i++) { v += r[i].v; V += r[i].V; } return v > 0 ? 2 * V / v - 1 : null; };
    const rv = n => { let x = 0; for (let i = L - n; i < L; i++) { const q = Math.log(r[i].c / r[i - 1].c); x += q * q; } return Math.sqrt(x); };
    let v5 = 0, v60 = 0; for (let i = L - 5; i < L; i++) v5 += r[i].v; for (let i = L - 60; i < L; i++) v60 += r[i].v;
    const tk = tick.get(s), mk = mark.get(s), lq = liq.get(s) || [], now = clock(); let ln = 0; for (const [t, u] of lq) if (t >= now - 300e3) ln += u;
    const oa = oi.get(s); let oic = null; if (oa && oa.length >= 2) { const last = oa[oa.length - 1]; let ref = null; for (const x of oa) if (last[0] - x[0] >= 15 * 60000 - 90e3) ref = x; if (ref) oic = (last[1] / ref[1] - 1) * 100; }
    const rv15 = rv(15), rv60 = rv(60);
    return [lr(r[L - 2].c, c), lr(r[L - 6].c, c), lr(r[L - 16].c, c), lr(r[L - 61].c, c), tiN(1), tiN(5), tiN(15), v60 > 0 ? v5 / (v60 / 12) : null, rv60 > 0 ? rv15 / (rv60 * 0.5) : null,
      tk && tk.h > tk.l ? (c - tk.l) / (tk.h - tk.l) : null, mk && mk.r !== null ? mk.r / (ivH.get(s) || 8) * 24 * 100 : null, tk && tk.q > 0 ? ln / (tk.q / 288) : null, oic,
      book.has(s) ? book.get(s) : null, rv60 * 1e4, tk ? tk.P : null, ...(QL.compute(r) || new Array(QL.NAMES.length).fill(null))].map(v => (v === null || v === undefined || !Number.isFinite(v) ? null : v));
  }
  function persistIc(m, h, line) { try { const f = icFile(m), day = f; if (icDay !== day) { icDay = day; fs.appendFileSync(f, JSON.stringify({ adlar: FN }) + '\n'); } fs.appendFileSync(f, JSON.stringify({ t: m, h, v: line }) + '\n'); } catch (e) { err('ic', e); } }
  let icSurum = 0;
  function loadIc() { icSurum++; const idx = new Map(FN.map((x, i) => [x, i])); let n = 0;
    for (const back of [2, 1, 0]) { const f = icFile(clock() - back * 86400e3); if (!fs.existsSync(f)) continue; let names = null;
      for (const ln of fs.readFileSync(f, 'utf8').split('\n')) { if (!ln) continue; let o; try { o = JSON.parse(ln); } catch { continue; } if (o.adlar) { names = o.adlar; continue; } if (!names || !Array.isArray(o.v)) continue;
        o.v.forEach((v, jx) => { const k = idx.get(names[jx]); if (k === undefined || v === null) return; const key = k + '|' + o.h; (ic[key] || (ic[key] = [])).push({ t: o.t, v }); if (ic[key].length > 3000) ic[key].shift(); }); n++; } }
    return n; }

  // ---- dakika döngüsü ----
  function minute(m = Math.floor(clock() / 60000) * 60000 - 60000) {
    if (snaps.has(m)) return null; const snap = new Map();
    for (const s of syms) { if (s === 'BTCUSDT' || (cross.size && !cross.has(s))) continue; const r = KL.get(s); if (!r || !r.length || r[r.length - 1].t !== m) continue; const f = feats(s, r); if (f) snap.set(s, { c: r[r.length - 1].c, f }); }
    if (snap.size < 15) return null;
    { const list = [...snap.keys()], t0 = clock(); let res = null; try { res = AM.evaluate(ALFA.list, AM.buildPanel(list, KL, m, PANEL_T, 'BTCUSDT')); } catch (e) { err('alfa', e); }
      let dolu = 0, tum = 0; list.forEach((s, i) => { const f = snap.get(s).f; for (const A of ALFA.list) { const v = res && res[A.name] ? res[A.name][i] : NaN; const ok = Number.isFinite(v); f.push(ok ? v : null); tum++; if (ok) dolu++; } });
      alfaMs = clock() - t0; alfaDolu = tum ? Math.round(100 * dolu / tum) : null; }
    try { aileSkor(snap, m); } catch (e) { err('aile', e); }
    snaps.set(m, snap); for (const k of [...snaps.keys()]) if (k < m - 70 * 60000) snaps.delete(k); lastMinute = m;
    for (const h of H) { const old = snaps.get(m - h * 60000); if (!old) continue; const common = [...old.keys()].filter(s => snap.has(s)); if (common.length < 15) continue;
      const ret = common.map(s => lr(old.get(s).c, snap.get(s).c)), line = new Array(NF).fill(null);
      for (let k = 0; k < NF; k++) { const xs = [], ys = []; common.forEach((s, i) => { const v = old.get(s).f[k]; if (Number.isFinite(v) && ret[i] !== null) { xs.push(v); ys.push(ret[i]); } });
        const v = spearman(xs, ys); line[k] = v === null ? null : Math.round(v * 1e4) / 1e4; if (v !== null) { const key = k + '|' + h; (ic[key] || (ic[key] = [])).push({ t: m, v }); if (ic[key].length > 3000) ic[key].shift(); } }
      icSurum++; persistIc(m, h, line); }
    if ((m / 60000) % REB === 0) return rebalance(m, snap);
    return null;
  }
  // R2544.361: dört formül ailesi ayrı ayrı askere gider. Değer, coinin o ailedeki sırasıdır: +1 en güçlü, −1 en zayıf. Her dakika tazelenir.
  const AILE = FN.map((n, k) => k < BASE.length ? 'temel' : k < NQ ? 'qlib' : n.startsWith('WQ') ? 'alpha' : 'gtja'); let alfa = { at: 0, puan: new Map() }, alfaW = null;
  function aileSkor(snap, m) {
    const w = lastW || (alfaW = alfaW || weightsAt(m)), puan = new Map();
    for (const a of ['temel', 'qlib', 'alpha', 'gtja']) { const sc = scoreSnap(snap, w.map((x, k) => AILE[k] === a ? x : 0)); if (!sc) continue; const l = [...sc.entries()].filter(x => Number.isFinite(x[1])).sort((x, y) => x[1] - y[1]); if (l.length < 12) continue; l.forEach(([s], i) => { const o = puan.get(s) || {}; o[a] = r4(2 * i / (l.length - 1) - 1); puan.set(s, o); }); }
    alfa = { at: clock(), puan };
  }
  const alfaOku = s => clock() - alfa.at <= 150000 ? alfa.puan.get(s) || null : null;
  function weightsAt(m) { return learnWeights(Array.from({ length: NF }, (_, k) => ic[k + '|15']), m); }
  // gölge çift: her 15 dk seçim, dakika kapanışından kâr/zarar, değişen bacakta %0,05 ücret (bacak = marj × kaldıraç)
  function golgeSettle(m, snap, pick, notional) {
    if (golge.pos) { let gross = 0; for (const [s, side] of golge.pos) { const p0 = golge.px.get(s), p1 = snap.get(s)?.c; if (p0 > 0 && p1 > 0) gross += side * (p1 / p0 - 1) * notional; }
      const nw = new Map(pick ? [[pick.long.sym, 1], [pick.short.sym, -1]] : []); let ch = 0; for (const [s, d] of nw) if (golge.pos.get(s) !== d) ch++; for (const [s, d] of golge.pos) if (nw.get(s) !== d) ch++;
      const fee = ch * notional * FEE; golge.recs.push({ t: m, gross: r4(gross), fee: r4(fee), net: r4(gross - fee) }); while (golge.recs.length > 2000) golge.recs.shift();
      try { fs.appendFileSync(path.join(dir, 'golge-cift.jsonl'), JSON.stringify({ t: m, pos: [...golge.pos], gross: r4(gross), fee: r4(fee) }) + '\n'); } catch {} }
    else if (pick) golge.recs.push({ t: m, gross: 0, fee: r4(2 * notional * FEE), net: r4(-2 * notional * FEE) });
    golge.pos = pick ? new Map([[pick.long.sym, 1], [pick.short.sym, -1]]) : null; golge.px = pick ? new Map([[pick.long.sym, snap.get(pick.long.sym).c], [pick.short.sym, snap.get(pick.short.sym).c]]) : null;
  }
  // JEV'e giden canlı veri (coin başına) — anlık ölçüler, gözlem adlarından
  const fx = name => { const k = FN.indexOf(name); return k; };
  const IX = { r1: fx('GETIRI_1DK'), r5: fx('GETIRI_5DK'), r15: fx('GETIRI_15DK'), r60: fx('GETIRI_60DK'), flow1: fx('AKIS_1DK'), flow5: fx('AKIS_5DK'), flow15: fx('AKIS_15DK'), volSurge: fx('HACIM_PATLAMASI'),
    dayPos: fx('GUNLUK_KONUM'), fundDay: fx('FONLAMA_GUNLUK'), liq5: fx('LIKIDASYON_NET_5DK'), oi15: fx('ACIK_POZISYON_15DK'), book: fx('DEFTER_DENGESIZLIGI'), vol60: fx('OYNAKLIK_60DK'), chg24: fx('DEGISIM_24S'), r6: fx('GT020') };
  const rnd = (v, d) => (Number.isFinite(v) ? Number(v.toFixed(d)) : null);
  // karşılaştırmalı öğrenme için iç veri (JEV paketine ayrıca gitmez; paketteki fiyat yolundan türetilebilir)
  function factsOf(snap, s) { const f = snap.get(s)?.f || [], g = k => (k >= 0 ? f[k] : null);
    return { r6: rnd(Number.isFinite(g(IX.r6)) ? g(IX.r6) * 100 : null, 1), r15: rnd(g(IX.r15), 1), r60: rnd(g(IX.r60), 1), flow5: rnd(g(IX.flow5), 3), volSurge: rnd(g(IX.volSurge), 2),
      oi15: rnd(g(IX.oi15), 2), fundDay: rnd(g(IX.fundDay), 3), book: rnd(g(IX.book), 3), liq5: rnd(g(IX.liq5), 2) }; }
  // R2544.280 (kullanıcı 09.12: "jeve giden bilgileri 48kb sınırına göre artır, verinin yanında görüş ve öneri de benzersiz olacak"):
  // her bilgi bir kez: fiyat yolu üst üste binmeden (15..1 dk dakikalık, 60..20 dk 5'er, 240..75 dk 15'er; şimdiki fiyata göre bps), son 15 dk hacim ve alıcı payı
  function pathOf(s) { const r = KL.get(s); if (!r || r.length < 242) return null; const L = r.length, now = r[L - 1].c; if (!(now > 0)) return null;
    const bp = k => (r[L - 1 - k] && r[L - 1 - k].c > 0 ? Math.round((r[L - 1 - k].c / now - 1) * 1e4) : null);
    const p1 = [], p5 = [], p15 = []; for (let k = 15; k >= 1; k--) p1.push(bp(k)); for (let k = 60; k >= 20; k -= 5) p5.push(bp(k)); for (let k = 240; k >= 75; k -= 15) p15.push(bp(k));
    let v60 = 0; for (let i = L - 60; i < L; i++) v60 += r[i].v; const av = v60 / 60, vol = [], buy = [];
    for (let i = L - 15; i < L; i++) { vol.push(av > 0 ? rnd(r[i].v / av, 1) : null); buy.push(r[i].v > 0 ? rnd(r[i].V / r[i].v, 2) : null); }
    return { p1, p5, p15, vol, buy }; }
  // kuralın görüşü: coin başına puana en çok katkı veren 5 gözlem (adlar pakette bir kez: ruleFeatures)
  function ruleContrib(snap, w, syms) {
    const top = w.map((v, k) => [k, v]).filter(x => x[1]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 40), list = [...snap.keys()], contrib = new Map(syms.map(x => [x, []]));
    for (const [k, wk] of top) { const have = list.filter(x => Number.isFinite(snap.get(x).f[k])); if (have.length < 15) continue;
      const rk = ranks(have.map(x => snap.get(x).f[k])); have.forEach((x, i) => { if (contrib.has(x)) contrib.get(x).push([k, wk * (rk[i] / (have.length - 1) - 0.5)]); }); }
    const used = []; const out = new Map();
    for (const [x, arr] of contrib) { const t5 = arr.sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 5); for (const [k] of t5) if (!used.includes(k)) used.push(k); out.set(x, t5); }
    for (const [x, t5] of out) out.set(x, t5.map(([k, c]) => [used.indexOf(k), rnd(c, 4)]));
    return { names: used.map(k => FN[k]), contrib: out };
  }
  function jevCoins(snap, sc, allowed, measured = [], rc = null) {
    return [...allowed].filter(s => snap.has(s)).map(s => { const f = snap.get(s).f, g = k => (k >= 0 ? f[k] : null), ar = arenaRows.get(s) || {};
      return { s, tier: ar.tier || null, rank: ar.rank ?? null, approach: ar.approach || null,
        sp: { velocity: ar.velocity ?? null, shortGainPct: ar.shortGainPct ?? null, rankJump: ar.rankJump ?? null, ignitionScore: ar.ignitionScore ?? null, volM: ar.volM ?? null },
        ...(pathOf(s) || {}), oi15: rnd(g(IX.oi15), 2), fundDay: rnd(g(IX.fundDay), 3), liq5: rnd(g(IX.liq5), 2), book: rnd(g(IX.book), 3), vol60: rnd(g(IX.vol60), 0),
        chg24: rnd(g(IX.chg24), 1), dayPos: rnd(g(IX.dayPos), 2), ruleScore: sc && sc.has(s) ? rnd(sc.get(s), 3) : null,
        ...(rc ? { rv: rc.contrib.get(s) || [] } : {}), mv: measured.map(m => rnd(g(FN.indexOf(m.feature)), 4)) }; });
  }
  // görüş ve öneriler (emir değil): kuralın çifti + en güçlü ölçülmüş ilişkinin işaret ettiği çift
  function viewsFor(snap, pick, measured, coins) {
    const v = []; if (pick) v.push({ by: 'RULE', long: pick.long.sym, short: pick.short.sym, basis: 'cross-sectional score; reasons per coin in rv' });
    const st = measured.filter(m => Number.isFinite(m.t) && Number.isFinite(m.half1) && Number.isFinite(m.half2) && Math.sign(m.half1) === Math.sign(m.ic) && Math.sign(m.half2) === Math.sign(m.ic)).sort((a, b) => Math.abs(b.t) - Math.abs(a.t))[0];
    if (st) { const k = FN.indexOf(st.feature), vals = coins.map(c => [c.s, snap.get(c.s)?.f[k]]).filter(x => Number.isFinite(x[1])).sort((a, b) => a[1] - b[1]);
      if (vals.length >= 2) { const lo = vals[0][0], hi = vals[vals.length - 1][0];
        v.push({ by: 'MEASURED', feature: st.feature, h: st.h, t: st.t, long: st.ic < 0 ? lo : hi, short: st.ic < 0 ? hi : lo, basis: st.ic < 0 ? 'negative IC: the lowest value tended to outperform over h minutes' : 'positive IC: the highest value tended to outperform over h minutes' }); } }
    return v;
  }
  // karne: gerçek kapanış kayıtlarından (TEST/CANLI × KURAL/JEV), ücret dahil
  let karneCache = { at: 0, v: null };
  function karneByVariant() {
    if (clock() - karneCache.at < 20000 && karneCache.v) return karneCache.v;
    const out = {}; const adir = path.join(dir, 'anlik');
    try { for (const f of fs.readdirSync(adir).filter(x => /^gercek-.*\.jsonl$/.test(x)).sort().slice(-7)) for (const ln of fs.readFileSync(path.join(adir, f), 'utf8').split(String.fromCharCode(10))) { if (!ln) continue; let r; try { r = JSON.parse(ln); } catch { continue; }
      const who = r.variant === 'JEV' ? 'JEV' : 'KURAL', k = (r.mode === 'LIVE' ? 'CANLI' : 'TEST') + '_' + who, o = out[k] || (out[k] = { n: 0, win: 0, gross: 0, fee: 0, net: 0 }); o.n++; if ((r.netUsd || 0) > 0) o.win++; o.gross += r.grossUsd || 0; o.fee += r.feeUsd || 0; o.net += r.netUsd || 0; } } catch {}
    for (const o of Object.values(out)) { o.gross = r4(o.gross); o.fee = r4(o.fee); o.net = r4(o.net); }
    karneCache = { at: clock(), v: out }; return out;
  }
  // ---- R2544.279 JEV ↔ KURAL karşılaştırmalı öğrenme ----
  const KF = ['r6', 'r15', 'r60', 'flow5', 'volSurge', 'oi15', 'fundDay', 'book', 'liq5'];
  const kiyasFile = path.join(dir, 'kiyas.json');
  let kiyas = { pending: null, n: 0, jevWins: 0, ruleWins: 0, ties: 0, jevNet: 0, ruleNet: 0, byReason: {}, diff: { JEV: { long: {}, short: {} }, KURAL: { long: {}, short: {} } }, recent: [] };
  try { const k = JSON.parse(fs.readFileSync(kiyasFile, 'utf8')); if (k && typeof k === 'object' && k.diff) kiyas = { ...kiyas, ...k }; } catch {}
  const saveKiyas = () => { try { fs.writeFileSync(kiyasFile + '.tmp', JSON.stringify(kiyas)); fs.renameSync(kiyasFile + '.tmp', kiyasFile); } catch (e) { err('kiyas', e); } };
  function decNet(dec, p0, snap, notional) { let net = 0;
    for (const [sym, sg] of [[dec.long, 1], [dec.short, -1]]) { if (!sym) continue; const a = p0[sym], b = snap.get(sym)?.c; if (!(a > 0 && b > 0)) return null; net += sg * (b / a - 1) * notional - 2 * FEE * notional; } return net; }
  function settleKiyas(m, snap, notional) {
    const P = kiyas.pending; if (!P) return null;
    if (m - P.t < REB * 60000) return null; kiyas.pending = null;
    if (m - P.t > 2 * REB * 60000) { saveKiyas(); return null; } // tur kaçtıysa (JEV cevapsız / yeniden başlatma) karşılaştırma yapılmaz
    const jn = decNet(P.jev, P.px, snap, notional), rn = decNet(P.rule, P.px, snap, notional); if (jn === null || rn === null) { saveKiyas(); return null; }
    const d = jn - rn, win = d > 0.05 ? 'JEV' : d < -0.05 ? 'KURAL' : 'BERABERE';
    kiyas.n++; kiyas.jevNet += jn; kiyas.ruleNet += rn; if (win === 'JEV') kiyas.jevWins++; else if (win === 'KURAL') kiyas.ruleWins++; else kiyas.ties++;
    const rk = P.jev.reason || 'YOK', R = kiyas.byReason[rk] || (kiyas.byReason[rk] = { n: 0, jevNet: 0, ruleNet: 0, jevWins: 0, ruleWins: 0 });
    R.n++; R.jevNet += jn; R.ruleNet += rn; if (win === 'JEV') R.jevWins++; if (win === 'KURAL') R.ruleWins++;
    if (win !== 'BERABERE') for (const side of ['long', 'short']) { const js = P.jev[side], rs = P.rule[side]; if (!js || !rs || js === rs) continue; const fj = P.facts[js] || {}, fr = P.facts[rs] || {};
      for (const f of KF) { if (!Number.isFinite(fj[f]) || !Number.isFinite(fr[f])) continue; const a = kiyas.diff[win][side][f] || (kiyas.diff[win][side][f] = { n: 0, sum: 0 }); a.n++; a.sum += fj[f] - fr[f]; } }
    if (Math.abs(d) >= 1) { kiyas.recent.unshift({ t: new Date(P.t).toISOString().slice(5, 16), win, you: { L: P.jev.long, S: P.jev.short, whyL: P.jev.whyLong ?? P.jev.reason ?? null, whyS: P.jev.whyShort ?? null }, rule: { L: P.rule.long, S: P.rule.short }, youUsd: r4(jn), ruleUsd: r4(rn) }); kiyas.recent = kiyas.recent.slice(0, 5); }
    const res = { t: new Date(P.t).toISOString(), win, jevNet: r4(jn), ruleNet: r4(rn), jev: P.jev, rule: P.rule }; journal('SEPET_KIYAS', null, res); saveKiyas(); return res;
  }
  // JEV'e giden ders: toplamlar + gerekçe karnesi + kazananın seçtiği coinle kaybedeninki arasındaki ortalama veri farkı + son 5 belirgin tur (tekrar yok)
  function lessonForJev() {
    if (!kiyas.n) return null;
    const avg = o => Object.fromEntries(Object.entries(o || {}).filter(([, a]) => a.n >= 3).map(([f, a]) => [f, r4(a.sum / a.n)]));
    return { rounds: kiyas.n, youBetter: kiyas.jevWins, ruleBetter: kiyas.ruleWins, ties: kiyas.ties, youNetUsd: r4(kiyas.jevNet), ruleNetUsd: r4(kiyas.ruleNet),
      byYourReason: Object.fromEntries(Object.entries(kiyas.byReason).map(([k, a]) => [k, { n: a.n, youNetUsd: r4(a.jevNet), ruleNetUsd: r4(a.ruleNet), youBetter: a.jevWins, ruleBetter: a.ruleWins }])),
      factGapWhenYouWon: { long: avg(kiyas.diff.JEV.long), short: avg(kiyas.diff.JEV.short) }, factGapWhenRuleWon: { long: avg(kiyas.diff.KURAL.long), short: avg(kiyas.diff.KURAL.short) }, recentDecisive: kiyas.recent };
  }
  async function rebalance(m, snap) {
    const w = weightsAt(m); lastW = w; const sc = scoreSnap(snap, w);
    const allowed = new Set(arenaNow());
    const pick = sc && allowed.size ? pickPair(sc, s => isBusy(s) && !(executor && executor.list().some(l => l.sym === s)), allowed) : null;
    const cfg = readConfig(root), notional = cfg.exec.marginQuote * cfg.exec.leverage;
    golgeSettle(m, snap, pick, notional); // gölge = KURAL'ın seçimi (JEV açıkken de karşılaştırma için ölçülür)
    if (cfg.exec.jev && typeof jevDecide === 'function') {
      settleKiyas(m, snap, notional);
      const measured = icTable(30).filter(r => r.n >= 20).slice(0, 12).map(r => ({ feature: r.gozlem, h: r.ufukDk, n: r.n, ic: r.ic, t: r.t, half1: r.yari1, half2: r.yari2 }));
      const free = new Set([...allowed].filter(s => !(isBusy(s) && !(executor && executor.list().some(l => l.sym === s))))), rc = sc ? ruleContrib(snap, w, [...free]) : null;
      const coins = jevCoins(snap, sc, free, measured, rc), views = viewsFor(snap, pick, measured, coins);
      if (coins.length < 2) { lastPick = { at: new Date(m).toISOString(), by: 'JEV', long: null, short: null, reason: allowed.size ? 'COIN_YOK' : 'OYUN_ALANI_YOK' }; return lastReb; }
      const k = karneByVariant(), openLegs = executor ? (executor.status().open || []).map(l => ({ sym: l.sym, side: l.side, mode: l.mode, pnlPct: l.pnlPct, minutes: Math.round((l.sec || 0) / 60) })) : [];
      jevStats.calls++; let r;
      try { r = await jevDecide({ coins, openLegs, measured, legUsd: notional, lesson: lessonForJev(), ruleFeatures: rc ? rc.names : [], views,
        karne: { rule: { canli: k.CANLI_KURAL || null, test: k.TEST_KURAL || null, shadow: { periods: golge.recs.length, netUsd: r4(golge.recs.reduce((a, x) => a + x.net, 0)) } }, you: { canli: k.CANLI_JEV || null, test: k.TEST_JEV || null } } }); }
      catch (e) { r = { ok: false, reason: String(e?.message || e).slice(0, 80) }; }
      if (!r || !r.ok) { jevStats.fail++; lastJev = { at: new Date(clock()).toISOString(), ok: false, reason: r?.reason || 'JEV_FAILED' };
        lastPick = { at: new Date(m).toISOString(), by: 'JEV', long: null, short: null, reason: 'JEV_CEVAPSIZ', jevReason: lastJev.reason };
        journal('SEPET_JEV_CEVAPSIZ', null, lastJev); return lastReb; } // yeni bacak yok; açık bacaklar borsadaki stopla kalır
      jevStats.ok++; jevStats.costUsd = r4(jevStats.costUsd + (finite(r.costUsd) || 0));
      lastJev = { at: new Date(clock()).toISOString(), ok: true, long: r.long, short: r.short, reason: r.reason, whyLong: r.whyLong || null, whyShort: r.whyShort || null, whyLongP: r.whyLongP ?? null, whyShortP: r.whyShortP ?? null, calls: r.calls ?? null, retried: !!r.retried, dropped: r.dropped || [], owner: r.owner, durationMs: r.durationMs, costUsd: r.costUsd };
      if (r.dropped && r.dropped.length) journal('SEPET_JEV_GEREKCESIZ', null, { dropped: r.dropped, at: lastJev.at }); // gerekçesiz bacak açılmadı
      const jp = { long: r.long ? { sym: r.long, score: sc && sc.has(r.long) ? r4(sc.get(r.long)) : null } : null, short: r.short ? { sym: r.short, score: sc && sc.has(r.short) ? r4(sc.get(r.short)) : null } : null };
      lastPick = { at: new Date(m).toISOString(), by: r.owner === 'COMMITTEE' ? 'KURUL' : 'JEV', ...jp, jevReason: r.reason, jevWhyLong: r.whyLong || null, jevWhyShort: r.whyShort || null, jevWhyLongP: r.whyLongP ?? null, jevWhyShortP: r.whyShortP ?? null, jevDropped: r.dropped || [], rule: pick ? { long: pick.long.sym, short: pick.short.sym } : null };
      journal('SEPET_JEV_KARAR', null, { ...lastJev, rule: lastPick.rule, bytes: r.requestBytes ?? null });
      { const syms = [...new Set([r.long, r.short, pick?.long.sym, pick?.short.sym].filter(Boolean))], byS = new Map(coins.map(c => [c.s, c]));
        kiyas.pending = { t: m, jev: { long: r.long || null, short: r.short || null, reason: r.reason || null, whyLong: r.whyLong || null, whyShort: r.whyShort || null }, rule: { long: pick?.long.sym || null, short: pick?.short.sym || null },
          px: Object.fromEntries(syms.map(x => [x, snap.get(x)?.c ?? null])), facts: Object.fromEntries(syms.map(x => [x, factsOf(snap, x)])) }; saveKiyas(); }
      return reconcile(jp.long || jp.short ? jp : null, snap, 'SEPET_YENILEME', r.owner === 'COMMITTEE' ? 'KURUL' : 'JEV');
    }
    lastPick = pick ? { at: new Date(m).toISOString(), by: 'KURAL', ...pick, weights: w.filter(x => x).length } : { at: new Date(m).toISOString(), by: 'KURAL', long: null, short: null, weights: w.filter(x => x).length, reason: !sc ? 'ISINIYOR' : (!allowed.size ? 'OYUN_ALANI_YOK' : 'CIFT_YOK') };
    // R2544.284 SPARTACUS ajanı: oyun alanındaki her coinin göreli güç sırası (1 = en güçlü); emir yok, seçim SPARTACUS'a aday ve JEV'e kanıt olur
    lastSira = sc ? [...sc.entries()].filter(([s, v]) => allowed.has(s) && Number.isFinite(v)).sort((a, b) => b[1] - a[1]).map(([s, v], i) => ({ sym: s, rank: i + 1, score: r4(v) })) : [];
    if (readConfig(root).ajan) return lastReb;
    return reconcile(pick, snap, 'SEPET_YENILEME');
  }
  // yürütücüyle eşleştir: hedefte olmayan bacak kapanır; eksik bacak açılır; çift tamamlanamazsa tüm bacaklar kapanır
  async function reconcile(pick, snap, why, variant = 'OGRENEN') {
    if (!executor || rebBusy) return lastReb; rebBusy = true;
    const out = { at: new Date(clock()).toISOString(), closed: [], opened: [], skipped: [], result: null };
    try {
      const target = new Map(pick ? [...(pick.long ? [[pick.long.sym, 'LONG']] : []), ...(pick.short ? [[pick.short.sym, 'SHORT']] : [])] : []);
      for (const l of executor.list()) if (target.get(l.sym) !== l.side) { const r = await executor.closeId(l.id, why); out.closed.push({ sym: l.sym, side: l.side, ok: !!r.ok, netUsd: r.netUsd ?? null, reason: r.reason || null }); }
      const held = new Set(executor.list().map(l => l.sym + '|' + l.side));
      for (const [sym, side] of target) { if (held.has(sym + '|' + side)) continue;
        const px = snap?.get(sym)?.c || null, score = side === 'LONG' ? pick.long?.score ?? null : pick.short?.score ?? null;
        const r = await executor.open({ key: 'SEPET|' + sym, sym, side, variant, gate: 'SEPET', tpPct: TP_PCT, slPct: SL_PCT, maxMs: MAX_MS, px,
          facts: { puan: score, karar: variant, jevGerekce: variant !== 'OGRENEN' ? (side === 'LONG' ? lastJev?.whyLong : lastJev?.whyShort) ?? null : null, jevGerekceP: variant !== 'OGRENEN' ? (side === 'LONG' ? lastJev?.whyLongP : lastJev?.whyShortP) ?? null : null, agirlikliGozlem: lastPick?.weights ?? null, ciftKarsi: side === 'LONG' ? pick.short?.sym ?? null : pick.long?.sym ?? null } });
        (r.ok ? out.opened : out.skipped).push({ sym, side, ok: !!r.ok, reason: r.reason || null }); }
      const now = executor.list();
      if (target.size === 2 && now.length !== 2 && now.length > 0) { // çıplak yön bahsi yok: tek bacak kaldıysa kapat
        for (const l of now) { const r = await executor.closeId(l.id, 'SEPET_TEK_BACAK'); out.closed.push({ sym: l.sym, side: l.side, ok: !!r.ok, netUsd: r.netUsd ?? null, reason: 'TEK_BACAK' }); }
        out.result = 'TEK_BACAK_KAPATILDI'; }
      else out.result = target.size === 2 ? (now.length === 2 ? 'CIFT_ACIK' : 'ACILAMADI') : target.size === 1 ? (now.length === 1 ? 'TEK_YON_ACIK' : 'ACILAMADI') : 'HEDEF_YOK';
      if (out.closed.length || out.opened.length || out.result === 'TEK_BACAK_KAPATILDI') journal('SEPET_YENILEME', null, { ...out, pick });
    } catch (e) { err('reconcile', e); out.result = 'HATA'; }
    finally { rebBusy = false; }
    lastReb = out; return out;
  }

  // ---- R2544.277 CANLI zarar sınırı ----
  let lossBusy = false, lastLoss = null;
  function liveLoss() {
    const cfg = readConfig(root), since = Date.parse(cfg.exec.liveAt || ''); if (!cfg.exec.live || !Number.isFinite(since)) return null;
    let realized = 0, n = 0; const adir = path.join(dir, 'anlik');
    for (let t = since - 86400e3; t <= clock() + 86400e3; t += 86400e3) { const f = path.join(adir, 'gercek-' + new Date(t).toISOString().slice(0, 10) + '.jsonl'); if (!fs.existsSync(f)) continue;
      for (const ln of fs.readFileSync(f, 'utf8').split(String.fromCharCode(10))) { if (!ln) continue; let r; try { r = JSON.parse(ln); } catch { continue; } if (r.mode !== 'LIVE' || !(Date.parse(r.exitAt) >= since)) continue; realized += finite(r.netUsd) || 0; n++; } }
    let unreal = 0, open = 0; const ex = executor ? executor.status() : null;
    for (const l of (ex && ex.open) || []) { if (l.mode !== 'LIVE') continue; const cur = finite(l.curPx) ?? finite(l.entry), q = finite(l.qty) || 0, e0 = finite(l.entry) || 0; if (!(cur > 0 && e0 > 0)) continue;
      unreal += (l.side === 'LONG' ? cur - e0 : e0 - cur) * q - q * (e0 + cur) * FEE; open++; }
    return { since: cfg.exec.liveAt, limit: cfg.exec.liveLossLimitUsd, realized: r4(realized), closedLegs: n, unrealized: r4(unreal), openLegs: open, total: r4(realized + unreal) };
  }
  async function lossCheck() {
    const cfg = readConfig(root);
    if (cfg.exec.lossHitAt && executor) { for (const l of executor.list()) if (l.mode === 'LIVE') await executor.closeId(l.id, 'SEPET_ZARAR_SINIRI'); } // kapatma başarısızsa her turda yeniden
    const L = liveLoss(); lastLoss = L; if (!L || lossBusy || !(L.total <= -cfg.exec.liveLossLimitUsd)) return L;
    lossBusy = true;
    try {
      writeConfig(root, { exec: { live: false, test: true, lossHitAt: new Date(clock()).toISOString(), lossHitUsd: L.total } });
      const closed = [];
      if (executor) for (const l of executor.list()) if (l.mode === 'LIVE') { const r = await executor.closeId(l.id, 'SEPET_ZARAR_SINIRI'); closed.push({ sym: l.sym, side: l.side, ok: !!r.ok, netUsd: r.netUsd ?? null }); }
      journal('SEPET_ZARAR_SINIRI', null, { ...L, closed, action: 'CANLI_KAPANDI_TESTE_DONULUYOR' }); log('SEPET ZARAR SINIRI ' + L.total + ' $ (sınır -' + cfg.exec.liveLossLimitUsd + ') CANLI kapandı');
      if (typeof onLossLimit === 'function') { try { await onLossLimit({ ...L, closed }); } catch (e) { err('lossLimit', e); } }
      lastLoss = { ...L, hit: true, closed }; return lastLoss;
    } finally { lossBusy = false; }
  }

  // R2544.277 tek bacak koruması: bir bacak borsadaki stopla (ya da dışarıdan) kapanırsa diğeri 15 dk'lık yenilemeyi beklemeden kapatılır
  // (çıplak yön bahsi yok; 08.12 16:18 TEST: RIVER AL 3 dk'da stop, SOXS SAT 12 dk tek başına kaldı)
  async function pairGuard() {
    if (!executor || rebBusy || !lastReb || lastReb.result !== 'CIFT_ACIK') return null;
    const open = executor.list(); if (open.length !== 1) return null;
    rebBusy = true;
    try { const l = open[0], r = await executor.closeId(l.id, 'SEPET_TEK_BACAK');
      const out = { at: new Date(clock()).toISOString(), closed: [{ sym: l.sym, side: l.side, ok: !!r.ok, netUsd: r.netUsd ?? null, reason: 'TEK_BACAK' }], opened: [], skipped: [], result: r.ok ? 'TEK_BACAK_KAPATILDI' : 'CIFT_ACIK' };
      journal('SEPET_TEK_BACAK', l.sym, out); if (r.ok) lastReb = out; return out; }
    catch (e) { err('pairGuard', e); return null; } finally { rebBusy = false; }
  }

  // ---- durum ----
  function st(a) { const n = a.length; if (!n) return null; const m = a.reduce((x, y) => x + y, 0) / n, sd = Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / n); return { n, m, t: n > 1 && sd > 0 ? m / (sd / Math.sqrt(n)) : null }; }
  // R2544.354: 1 836 gözlem listesi her Office sorgusunda baştan süzülüyor, çekirdeği ~0,5 sn donduruyordu. Tablo dakikada bir değişir:
  // dakika başına bir kez, ara liste kurmadan (aynı sayı, aynı sıra) ve küçük dilimlerle arkada hesaplanır; ekran o sırada son tabloyu görür.
  let icOnbellek = null, icArkada = false;
  function icTable(limit = 15) {
    const kopya = () => icOnbellek.rows.map(x => ({ ...x }));
    if (icOnbellek && icOnbellek.limit === limit) { if (icOnbellek.surum !== icSurum && !icArkada) { icArkada = true; const it = icHesap(limit), adim = () => {
      let r; try { r = it.next(); } catch (e) { icArkada = false; err('icTablo', e); return; } if (r.done) icArkada = false; else setImmediate(adim); }; setImmediate(adim); } return kopya(); }
    const it = icHesap(limit); while (!it.next().done); return kopya(); }
  function* icHesap(limit) { const surum = icSurum;
    const rows = [], top = (a, i, j) => { let s = 0; for (; i < j; i++) s += a[i]; return s; };
    const nov = [];
    for (let k = 0; k < NF; k++) { if (k && k % 30 === 0) yield; for (const h of H) { const a = ic[k + '|' + h]; if (!a || a.length < 10) continue;
      nov.length = 0; let hep = 0; for (let i = 0; i < a.length; i++) { const x = a[i], q = x.t / 60000, d = q | 0; hep += x.v; if (d === q && d % h === 0) nov.push(x.v); }
      const n = nov.length; if (n < 10) continue; const m = top(nov, 0, n) / n; let kare = 0; for (let i = 0; i < n; i++) kare += (nov[i] - m) ** 2;
      const sd = Math.sqrt(kare / n), t = sd > 0 ? m / (sd / Math.sqrt(n)) : null, hf = Math.floor(n / 2);
      rows.push({ gozlem: FN[k], ufukDk: h, n, ic: r4(hep / a.length), t: t !== null ? r4(t) : null, yari1: r4(top(nov, 0, hf) / hf), yari2: r4(top(nov, hf, n) / (n - hf)) }); } }
    icOnbellek = { surum, limit, rows: rows.sort((a, b) => Math.abs(b.t || 0) - Math.abs(a.t || 0)).slice(0, limit) }; }
  function status() {
    const cfg = readConfig(root), ex = executor ? executor.status() : null, w = lastW || [], wn = w.filter(x => x).length;
    const g = golge.recs, gNet = g.reduce((s, x) => s + x.net, 0), gHalf = Math.floor(g.length / 2);
    const icN = (ic[FN.indexOf('GETIRI_15DK') + '|15'] || []).filter(x => x.t >= clock() - W_WINDOW_MIN * 60000).length;
    return { ok: true, version: SEPET_VERSION, enabled: cfg.enabled, running: started, ajan: cfg.ajan === true, ajanGorunumu: agentView(), exec: cfg.exec, gozlemSayisi: NF, formul: { hesaplanan: ALFA.list.length, disarida: ALFA.dropped.map(x => x.name + ': ' + x.why) },
      evren: cross.size || syms.length, oyunAlani: lastArena, sonDakika: lastMinute ? new Date(lastMinute).toISOString() : null, alfaMs, alfaDoluPct: alfaDolu, kayipMumGeriCekilen: gapFilled,
      ogrenme: { durum: wn ? 'AGIRLIKLI' : 'ISINIYOR', son3saatIcOlcumu: icN, gereken: W_MIN_N, agirlikliGozlem: wn,
        enGucluAgirliklar: w.map((v, k) => [FN[k], v]).filter(x => x[1]).sort((a, b) => Math.abs(b[1]) - Math.abs(a[1])).slice(0, 10).map(([n, v]) => ({ gozlem: n, agirlik: r4(v) })) },
      kiyas: { tur: kiyas.n, jevDahaIyi: kiyas.jevWins, kuralDahaIyi: kiyas.ruleWins, berabere: kiyas.ties, jevNetUsd: r4(kiyas.jevNet), kuralNetUsd: r4(kiyas.ruleNet), ders: lessonForJev() },
      jev: { acik: cfg.exec.jev === true, bagli: typeof jevDecide === 'function', son: lastJev, cagri: jevStats.calls, basarili: jevStats.ok, cevapsiz: jevStats.fail, maliyetUsd: jevStats.costUsd }, karneKarar: karneByVariant(),
      sonSecim: lastPick, sonYenileme: lastReb, kural: { bacak: '1 AL + 1 SAT', yenilemeDk: REB, stopPct: SL_PCT * 100, hedef: 'yok (%50)', emniyetSureSaat: MAX_MS / 3600e3 },
      golgeKarne: { not: 'gölge: dakika kapanışı, kayma yok — TEST/CANLI karnesi değildir', donem: g.length, netUsd: r4(gNet), brutUsd: r4(g.reduce((s, x) => s + x.gross, 0)), ucretUsd: r4(g.reduce((s, x) => s + x.fee, 0)),
        enIyiHaric: g.length ? r4(gNet - Math.max(...g.map(x => x.net))) : null, yari1: r4(g.slice(0, gHalf).reduce((s, x) => s + x.net, 0)), yari2: r4(g.slice(gHalf).reduce((s, x) => s + x.net, 0)) },
      yurutucu: ex ? { mode: ex.mode, armed: ex.armed, activeNow: ex.activeNow, enabled: ex.enabled, marginQuote: ex.marginQuote, leverage: ex.leverage, open: ex.open, recent: (ex.recent || []).slice(0, 20), stats: ex.stats, skips: ex.skips, lastError: ex.lastError } : null,
      zararSiniri: { limitUsd: readConfig(root).exec.liveLossLimitUsd, canliAcildi: readConfig(root).exec.liveAt, tetiklendi: readConfig(root).exec.lossHitAt, tetikUsd: readConfig(root).exec.lossHitUsd, simdi: lastLoss },
      icTablosu: icTable(), lastError };
  }
  async function start() {
    if (started) return; started = true;
    try { const n = loadIc(); if (n) log('SEPET IC kaydı okundu ' + n); } catch (e) { err('icload', e); }
    try { await universe(); } catch (e) { err('universe', e); }
    mconnect(); pconnect();
    if (autoTimers) {
      timers.push(setInterval(() => universe().catch(e => err('universe', e)), 5 * 60000)); // oyun alanı 5 dk'da bir yenilenir
      timers.push(setInterval(() => pollOI().catch(() => {}), 5 * 60000)); setTimeout(() => pollOI().catch(() => {}), 15000);
      timers.push(setInterval(() => { lossCheck().then(() => pairGuard()).catch(e => err('lossCheck', e)); }, 5000)); // R2544.277 CANLI zarar sınırı + tek bacak koruması
      timers.push(setInterval(() => { try { const sec = new Date(clock()).getUTCSeconds(); if (sec >= 3 && sec <= 25) { const p = minute(); if (p && p.catch) p.catch(e => err('rebalance', e)); } } catch (e) { err('minute', e); } }, 2000));
      for (const t of timers) t.unref?.();
    }
  }
  function stop() { started = false; for (const t of timers) clearInterval(t); timers = []; try { mws?.close(); } catch {} try { pws?.close(); } catch {} }
  // R2544.284: SPARTACUS'un okuduğu ajan görünümü (yalnız kural seçimi + sıra; JEV'e giden kanıt)
  function agentView() {
    if (!lastPick) return null;
    return { at: lastPick.at, by: lastPick.by, long: lastPick.long?.sym || null, short: lastPick.short?.sym || null, weights: lastPick.weights ?? null, reason: lastPick.reason || null, sira: lastSira };
  }
  return { start, stop, status, agentView, alfaOku, readConfig: () => readConfig(root), setConfig: p => writeConfig(root, p), minute, rebalance, reconcile, lossCheck, liveLoss, pairGuard, settleKiyas, lessonForJev,
    _test: { kiyas: () => kiyas, KL, snaps, ic, FN, golge, onKline, onMarket, feats, weightsAt, universe, setSyms: a => { syms = a; }, setCross: a => { cross = new Set(a); } } };
}
module.exports = { createSepet, readConfig, writeConfig, learnWeights, scoreSnap, pickPair, spearman, buildSepetLesson, SEPET_VERSION, SL_PCT, TP_PCT, MAX_MS };
