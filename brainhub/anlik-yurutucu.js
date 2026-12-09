'use strict';
// R2544.202 ANLIK YÜRÜTÜCÜ (kullanıcı 30.11: "SEN HAZIRLA, biz onu kârlı duruma getireceğiz, koordineyi sağlayacağız").
// Gölge ANLIK hattında SEÇİLEN KAPI (varsayılan JEV + karne) bir işlem açtığı ANDA gerçek lot açar:
//   TEST = kâğıt borsa, CANLI = Binance; ikisi de AYNI çağrılar (TEST = CANLI). Anahtarlar ayrı: exec.test / exec.live, ikisi de varsayılan KAPALI;
//   açıp kapatan kullanıcıdır (Office kartı). Sistemin çalışma izni (arm) yoksa açmaz.
// Hız (kullanıcı: "gecikmeye asla müsaade yok"): sembol bilgisi, pozisyon kipi ve kaldıraç ÖNCEDEN hazırlanır; sinyalde tek piyasa emri,
//   ardından borsada stop + hedef aynı anda. LLM emir yolunda beklenmez (JEV izni önceden verilmiş olur).
// Çıkış: borsadaki stop / hedef ya da süre dolunca (10-60 sn) piyasa emriyle. Stop konamazsa lot hemen kapatılır.
// Marj = kullanıcının rakamı (varsayılan 15 $), kaldıraç 10x..20x (kullanıcı seçer), en çok 5 açık lot, coin başına 1 lot.
const fs = require('fs'), path = require('path'), crypto = require('crypto');

const EXEC_VERSION = 'R2544.216-ANLIK-YURUTUCU';
// R2544.216 KÂR TAKİBİ + JEV ÇIKIŞ YÖNETİMİ (kullanıcı 01.12: "60 saniye pozda kal demedim; kârlı işlem iyi ise JEV'e ve verilere göre kâr takibi yapılabilir, JEV çık diyene kadar tutulur"):
// Zorunlu 60 sn kapatma kalkar. Girişten itibaren anlık kâr takibiyle borsadaki stop yalnız risk azaltan yönde (başa baş → iz süren) taşınır (önce yeni stop konur, sonra eski silinir; stopsuz an yok).
// JEV her turda açık lotları görüp HOLD / TIGHTEN / EXIT_NOW verir; EXIT_NOW ve TIGHTEN anında uygulanır (bekleme kapısı yok).
const KAR_TAKIP = { beAtR: 0.6, beMinPct: 0.0025, beFeeBuf: 0.0012, trailStartR: 1.0, trailGapR: 0.5, trailTightAtR: 2.0, trailTightGapR: 0.35, jevTightenGapR: 0.25, minStepR: 0.15, curRoomPct: 0.0005, moveCoolMs: 2500 };
const finite = v => { const n = Number(v); return Number.isFinite(n) ? n : null; };
const r4 = v => Number.isFinite(v) ? Number(v.toFixed(4)) : null;
// R2544.208 (kullanıcı 01.12: "min 10x max 25x; kaldıraca JEV karar verecek"): JEV'in seçtiği kaldıraç; tasfiye her zaman stoptan sonra (sabit kural 2):
// izole tasfiye mesafesi ~ 1/kaldıraç - bakım marjı (temkinli %1); stop + %0,5 pay sığmıyorsa kaldıraç düşürülür, 10x'te de sığmıyorsa işlem yok.
const LEV_FLOOR = 10, MMR = 0.01, LIQ_ROOM = 0.005;
function safeLeverage(want, slPct, maxLev) { const cap = Math.floor(1 / (slPct + MMR + LIQ_ROOM)), lev = Math.min(Math.max(LEV_FLOOR, Math.round(want)), maxLev, cap); return lev >= LEV_FLOOR ? lev : null; }
const floorStep = (v, s) => (v > 0 && s > 0 ? Number((Math.floor(v / s + 1e-10) * s).toPrecision(15)) : null);
const tickPx = (v, t, mode) => { if (!(v > 0 && t > 0)) return null; const q = mode === 'down' ? Math.floor(v / t + 1e-10) : Math.ceil(v / t - 1e-10); return Number((q * t).toPrecision(15)); };
function filtersOf(si) {
  const fl = Array.isArray(si?.filters) ? si.filters : [], by = t => fl.find(x => x?.filterType === t) || {};
  const lot = by('MARKET_LOT_SIZE').stepSize ? by('MARKET_LOT_SIZE') : by('LOT_SIZE');
  return { lotStep: finite(lot.stepSize), minQty: finite(lot.minQty) || 0, maxQty: finite(lot.maxQty), tickSize: finite(by('PRICE_FILTER').tickSize), minNotional: finite(by('MIN_NOTIONAL').notional) || 0 };
}

const RESTORE_MS = 48 * 3600000; // R2544.283: yeniden başlayınca son 48 saatin kapanışları listeye ve sayaca geri gelir
function createAnlikExecutor({ transport, credentials = () => null, credentialsReady = c => !!c, armed = () => false, testMode = () => true, readExec = () => ({}), balance = () => null, lanes = () => null, onLesson = null,
  symbolBusy = () => false, topUp = async () => {}, journal = () => {}, log = () => {}, clock = () => Date.now(), dataDir = null, autoTimers = true } = {}) {
  const dir = dataDir ? path.join(dataDir, 'anlik') : null; if (dir) try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  const openFile = dir ? path.join(dir, 'yurutucu-acik.json') : null;
  const lots = new Map(), inflight = new Set(), recent = [], skips = {}, prep = new Map();
  const stats = { TEST: { n: 0, win: 0, gross: 0, fee: 0, net: 0 }, LIVE: { n: 0, win: 0, gross: 0, fee: 0, net: 0 } };
  let filters = { at: 0, map: null }, hedge = { at: 0, mode: null, v: false }, lastError = null, timers = [], managing = false, lastPosCheck = 0;
  if (openFile) try { const a = JSON.parse(fs.readFileSync(openFile, 'utf8')); if (Array.isArray(a)) for (const l of a) if (l && l.id && l.sym) lots.set(l.id, { ...l, status: 'OPEN' }); } catch {}
  // R2544.283 (kullanıcı 09.12: "pc kapanmış, gece işlemlerini ofiste göremiyorum"): kapanan işlemler bellekteydi, yeniden başlayınca liste ve sayaç sıfırlanıyordu.
  // Açılışta son 48 saatin kapanışları kendi gercek-*.jsonl dosyalarından geri yüklenir (liste + sayaç aynı kayıttan).
  if (dir) try { const since = clock() - RESTORE_MS, rows = [];
    for (const f of fs.readdirSync(dir).filter(x => /^gercek-\d{4}-\d{2}-\d{2}\.jsonl$/.test(x)).sort().slice(-4))
      for (const line of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) { if (!line.trim()) continue; let r = null; try { r = JSON.parse(line); } catch { continue; }
        const t = Date.parse(r?.exitAt || ''); if (r && r.id && r.mode && Number.isFinite(t) && t >= since && t <= clock() + 60000) rows.push([t, r]); }
    const seen = new Set(); for (const [, r] of rows.sort((x, y) => x[0] - y[0])) { if (seen.has(r.id)) continue; seen.add(r.id);
      const s = stats[r.mode] || (stats[r.mode] = { n: 0, win: 0, gross: 0, fee: 0, net: 0 }), net = finite(r.netUsd) || 0;
      s.n++; if (net > 0) s.win++; s.gross += finite(r.grossUsd) || 0; s.fee += finite(r.feeUsd) || 0; s.net += net; recent.push(r); }
    while (recent.length > 60) recent.shift(); } catch {}
  const save = () => { if (openFile) try { fs.writeFileSync(openFile, JSON.stringify([...lots.values()])); } catch {} };
  const skip = r => { skips[r] = (skips[r] || 0) + 1; return { ok: false, reason: r }; };
  const modeNow = () => (testMode() ? 'TEST' : 'LIVE');
  const cfgNow = () => { const c = readExec() || {}; return { test: c.test === true, live: c.live === true, gate: c.gate || 'JEV_KARNE', marginQuote: finite(c.marginQuote) ?? 15,
    maxPositions: finite(c.maxPositions) ?? 5, maxLeverage: Math.max(10, Math.min(25, finite(c.maxLeverage) ?? 25)), leverage: Math.max(10, Math.min(25, finite(c.leverage) ?? 10)), autoLive: c.autoLive === true, liveBy: c.liveBy || null }; };
  const enabledNow = c => (modeNow() === 'TEST' ? c.test : c.live);
  const call = (m, ep, params, signed = true) => transport._fetchJson(m, ep, { params, credentials: credentials(), signed });

  async function symInfo(sym) {
    const now = clock();
    if (!filters.map || now - filters.at > 600e3) { const info = await transport._fetchJson('GET', '/fapi/v1/exchangeInfo'); const m = new Map();
      for (const si of Array.isArray(info?.symbols) ? info.symbols : []) m.set(si.symbol, filtersOf(si)); filters = { at: now, map: m }; }
    return filters.map.get(sym) || null;
  }
  async function hedgeMode() { const now = clock(), mode = modeNow(); if (hedge.mode !== mode || now - hedge.at > 600e3) { const r = await call('GET', '/fapi/v1/positionSide/dual', {}); hedge = { at: now, mode, v: r?.dualSidePosition === true }; } return hedge.v; }
  // Kaldıraç önceden ayarlanır (coin listeye girince). Başka hattın açık lotu olan coinde kaldıraca dokunulmaz.
  async function prepare(sym, c, levWant = c.leverage) {
    const mode = modeNow(), k = mode + '|' + sym, p = prep.get(k), now = clock();
    if (p && p.want === levWant && now - p.at < 1800e3) return p;
    if (symbolBusy(sym)) return { ok: false, reason: 'ANLIK_SYMBOL_BUSY' };
    const f = await symInfo(sym); if (!f || !(f.lotStep > 0 && f.tickSize > 0)) { const x = { ok: false, reason: 'ANLIK_SYMBOL_INFO_MISSING', at: now, want: levWant }; prep.set(k, x); return x; }
    let lev = null;
    // coinin Binance tavanı düşükse sırayla daha düşük kaldıraç (10x'in altına inilmez)
    for (const want of [...new Set([levWant, ...[20, 15, 12, 10].filter(x => x < levWant)])]) { try { const a = await call('POST', '/fapi/v1/leverage', { symbol: sym, leverage: String(want) }); if (finite(a?.leverage) === want) { lev = want; break; } } catch {} }
    const x = lev ? { ok: true, f, leverage: lev, at: now, want: levWant } : { ok: false, reason: 'ANLIK_LEVERAGE_UNDER_10X', at: now, want: levWant }; prep.set(k, x); return x;
  }
  async function warm(symbols) { const c = cfgNow(); if (!enabledNow(c) || !credentialsReady(credentials())) return; try { await hedgeMode(); } catch {}
    for (const s of (symbols || []).slice(0, 20)) { try { await prepare(s, c); } catch (e) { lastError = String(e?.message || e).slice(0, 120); } } }

  async function open({ key = null, sym, side, variant, gate, tpPct, slPct, maxMs, px, facts = null, leverage = null, profitManage = false } = {}) {
    const c = cfgNow(), mode = modeNow();
    if (!enabledNow(c)) return skip(mode === 'TEST' ? 'ANLIK_EXEC_TEST_OFF' : 'ANLIK_EXEC_LIVE_OFF');
    if (gate !== c.gate) return skip('ANLIK_GATE_NOT_SELECTED');
    if (!armed()) return skip('LIVE_NOT_ARMED');
    const creds = credentials(); if (!credentialsReady(creds)) return skip('BINANCE_CREDENTIALS_REQUIRED');
    if (!['LONG', 'SHORT'].includes(side) || !(px > 0) || !(tpPct > 0) || !(slPct > 0) || !(maxMs > 0)) return skip('ANLIK_INPUT_INVALID');
    if (lots.size + inflight.size >= c.maxPositions) return skip('ANLIK_MAX_POSITIONS');
    if (inflight.has(sym) || [...lots.values()].some(l => l.sym === sym) || symbolBusy(sym)) return skip('ANLIK_SYMBOL_BUSY');
    inflight.add(sym); const t0 = clock();
    try {
      const levBy = finite(leverage) ? 'JEV' : 'AYAR', levWant = safeLeverage(finite(leverage) ?? c.leverage, slPct, c.maxLeverage); if (!levWant) return skip('ANLIK_STOP_TASFIYEYE_YAKIN');
      const p = await prepare(sym, c, levWant); if (!p.ok) return skip(p.reason);
      const f = p.f, notional = c.marginQuote * p.leverage, qty = floorStep(notional / px, f.lotStep);
      if (!(qty > 0) || qty < f.minQty || (f.maxQty && qty > f.maxQty) || qty * px < f.minNotional) return skip('ANLIK_QUANTITY_INVALID');
      if (mode === 'TEST') { try { await topUp(c.marginQuote); } catch {} } // TEST'te marj yüzünden fren yok (sabit kural A)
      const hm = await hedgeMode(), id = 'an' + crypto.randomBytes(6).toString('hex');
      let entry; try { entry = await call('POST', '/fapi/v1/order', { symbol: sym, side: side === 'LONG' ? 'BUY' : 'SELL', positionSide: hm ? side : 'BOTH', type: 'MARKET', quantity: String(qty), newClientOrderId: 'ANE' + id, newOrderRespType: 'RESULT' }); }
      catch (e) { lastError = String(e?.message || 'ANLIK_ENTRY_FAILED').slice(0, 120); return skip('ANLIK_ENTRY_REJECTED'); }
      const executed = finite(entry?.executedQty);
      if (!(executed > 0)) { journal('ANLIK_GERCEK_BELIRSIZ', sym, { id, mode, side, variant, orderId: entry?.orderId ?? null, note: 'dolum belirsiz; elle kontrol' }); return skip('ANLIK_FILL_UNCLEAR'); }
      const ep = finite(entry?.avgPrice) > 0 ? finite(entry.avgPrice) : px, L = side === 'LONG', pm = profitManage === true;
      const stopPx = tickPx(L ? ep * (1 - slPct) : ep * (1 + slPct), f.tickSize, L ? 'down' : 'up'), tpPx = pm ? null : tickPx(L ? ep * (1 + tpPct) : ep * (1 - tpPct), f.tickSize, L ? 'down' : 'up');
      const [stop, tp] = pm
        ? [await transport.placeRunnerStop({ symbol: sym, side, hedgeMode: hm, quantity: executed, triggerPrice: stopPx, clientAlgoId: 'ANS' + id, credentials: creds }), { ok: false, reason: 'KAR_TAKIP' }]
        : await Promise.all([
          transport.placeRunnerStop({ symbol: sym, side, hedgeMode: hm, quantity: executed, triggerPrice: stopPx, clientAlgoId: 'ANS' + id, credentials: creds }),
          transport.placeTakeProfit({ symbol: sym, side, hedgeMode: hm, quantity: executed, triggerPrice: tpPx, clientAlgoId: 'ANT' + id, credentials: creds })]);
      const lot = { id, key, sym, side, variant, gate, mode, qty: executed, entryPrice: ep, signalPx: px, stopPx, initialStopPx: stopPx, tpPx, stopAlgoId: stop.ok ? stop.algoId : null, tpAlgoId: tp.ok ? tp.algoId : null,
        tickSize: f.tickSize, hedge: hm, leverage: p.leverage, leverageWant: finite(leverage), leverageBy: levBy, marginQuote: c.marginQuote, slPct, tpPct, openedAt: clock(), signalAt: t0, maxMs, facts,
        profitManage: pm, bestPx: ep, bestPct: 0, curPx: ep, curPct: 0, stopPhase: 'KORUMA', stopMoves: 0, lastMoveAt: 0, lastJev: null, status: 'OPEN' };
      if (!stop.ok) { // stopsuz lot yaşamaz
        lots.set(id, lot); const r = await closeLot(lot, 'STOP_KONAMADI'); journal('ANLIK_GERCEK_IPTAL', sym, { id, mode, side, variant, stop: stop.reason || null, close: r });
        return { ok: false, reason: 'ANLIK_STOP_PROTECTION_FAILED', orderPlaced: true };
      }
      lots.set(id, lot); save();
      journal('ANLIK_GERCEK_ACILDI', sym, { id, mode, side, variant, gate, qty: executed, entry: ep, stop: stopPx, target: tpPx, leverage: p.leverage, leverageBy: levBy, leverageWant: finite(leverage), marginQuote: c.marginQuote, latencyMs: clock() - t0, tp: pm ? 'KAR_TAKIP' : (tp.ok ? 'BORSADA' : (tp.reason || 'YOK')), profitManage: pm });
      return { ok: true, id, entryPrice: ep, latencyMs: clock() - t0 };
    } catch (e) { lastError = String(e?.message || e).slice(0, 120); return skip('ANLIK_OPEN_ERROR'); }
    finally { inflight.delete(sym); }
  }

  async function cancelAlgos(l) { const creds = credentials();
    await Promise.all([l.stopAlgoId, l.tpAlgoId].filter(x => x !== null && x !== undefined).map(a => transport.cancelAlgoOrder({ algoId: a, credentials: creds }).catch(() => null))); }
  async function closeLot(l, why) {
    if (l.status !== 'OPEN') return { ok: false, reason: 'ANLIK_ALREADY_CLOSING' }; l.status = 'CLOSING'; l.lastTry = clock();
    let gone = false, err = null; // önce kapat, sonra borsadaki stop/hedefi sil: kapanış başarısızsa lot stopsuz kalmaz
    try { await call('POST', '/fapi/v1/order', { symbol: l.sym, side: l.side === 'LONG' ? 'SELL' : 'BUY', positionSide: l.hedge ? l.side : 'BOTH', type: 'MARKET', quantity: String(l.qty), ...(l.hedge ? {} : { reduceOnly: 'true' }), newClientOrderId: 'ANX' + l.id, newOrderRespType: 'RESULT' }); }
    catch (e) { const code = Number(e?.body?.code ?? e?.code); if (code === -2022) gone = true; else err = String(e?.message || e).slice(0, 120); }
    if (err) { l.status = 'OPEN'; l.closeError = err; l.closeTries = (l.closeTries || 0) + 1; lastError = err; save(); return { ok: false, reason: err }; } // bir sonraki turda yeniden
    return finalize(l, gone ? 'BORSA' : why);
  }
  async function finalize(l, why) {
    let gross = 0, fee = 0, exitQty = 0, exitVal = 0;
    try { const tr = await call('GET', '/fapi/v1/userTrades', { symbol: l.sym, startTime: String(Math.floor(l.openedAt - 2000)), limit: '100' });
      for (const t of Array.isArray(tr) ? tr : []) { if (finite(t.time) < l.openedAt - 2000) continue; gross += finite(t.realizedPnl) || 0; fee += finite(t.commission) || 0;
        const exitSide = l.side === 'LONG' ? 'SELL' : 'BUY'; if (String(t.side).toUpperCase() === exitSide) { exitQty += finite(t.qty) || 0; exitVal += (finite(t.qty) || 0) * (finite(t.price) || 0); } } }
    catch (e) { lastError = 'userTrades: ' + String(e?.message || e).slice(0, 80); }
    const exit = exitQty > 0 ? exitVal / exitQty : null, L = l.side === 'LONG';
    if (why === 'BORSA' && exit) {
      if (l.profitManage && (l.stopMoves || 0) > 0 && (l.stopPhase === 'BASABAS' || l.stopPhase === 'IZ_SUREN') && (L ? exit >= l.entryPrice * 0.999 : exit <= l.entryPrice * 1.001)) why = 'KAR_STOPU';
      else if (l.tpPx && (L ? exit >= l.tpPx * 0.999 : exit <= l.tpPx * 1.001)) why = 'HEDEF';
      else if (l.stopPx && (L ? exit <= l.stopPx * 1.001 : exit >= l.stopPx * 0.999)) why = 'STOP';
      else why = 'BORSA';
    }
    await cancelAlgos(l);
    const net = gross - fee, s = stats[l.mode] || (stats[l.mode] = { n: 0, win: 0, gross: 0, fee: 0, net: 0 }); s.n++; if (net > 0) s.win++; s.gross += gross; s.fee += fee; s.net += net;
    const rec = { id: l.id, mode: l.mode, sym: l.sym, side: l.side, variant: l.variant, gate: l.gate, entryAt: new Date(l.openedAt).toISOString(), exitAt: new Date(clock()).toISOString(),
      sec: Math.round((clock() - l.openedAt) / 100) / 10, entry: l.entryPrice, exit: r4(exit), qty: l.qty, leverage: l.leverage, marginQuote: l.marginQuote, why,
      grossUsd: r4(gross), feeUsd: r4(fee), netUsd: r4(net), facts: l.facts || null };
    recent.push(rec); while (recent.length > 60) recent.shift(); lots.delete(l.id); save();
    if (dir) try { fs.appendFileSync(path.join(dir, 'gercek-' + new Date(clock()).toISOString().slice(0, 10) + '.jsonl'), JSON.stringify(rec) + '\n'); } catch {}
    journal('ANLIK_GERCEK_KAPANDI', l.sym, rec);
    // R2544.212 (sabit kural A: "açılan bütün işlemler beyne yazılır"; kullanıcı 01.12: "bunca işlem beyne doğru iletiliyor mu?"): ders olarak ana beyne
    if (typeof onLesson === 'function') { try { onLesson({ ...rec, stopPx: l.stopPx, tpPx: l.tpPx, slPct: l.slPct ?? null, openedAt: l.openedAt, closedAt: clock(), leverageBy: l.leverageBy || null }); } catch (e) { lastError = 'ders: ' + String(e?.message || e).slice(0, 80); } }
    return { ok: true, ...rec };
  }
  // R2544.216 kâr takibi: girişten itibaren her fiyat güncellemesinde en iyi kâr (MFE) izlenir; stop yalnız risk azaltan yönde taşınır.
  function onPrice(sym, bid, ask, now = clock()) {
    const s = String(sym || '').toUpperCase();
    for (const l of lots.values()) {
      if (l.status !== 'OPEN' || l.sym !== s) continue;
      const L = l.side === 'LONG', px = L ? finite(bid) : finite(ask); if (!(px > 0) || !(l.entryPrice > 0)) continue;
      const pct = L ? (px - l.entryPrice) / l.entryPrice : (l.entryPrice - px) / l.entryPrice;
      l.curPx = px; l.curPct = pct; l.priceAt = now;
      if (!Number.isFinite(l.bestPct) || pct > l.bestPct) { l.bestPct = pct; l.bestPx = px; }
    }
  }
  function desiredTrail(l) {
    if (!l || l.profitManage !== true || !(l.slPct > 0) || !(l.entryPrice > 0)) return null;
    const bestPct = Number.isFinite(l.bestPct) ? l.bestPct : 0, bestR = bestPct / l.slPct;
    let lvlPct = null, phase = null;
    if (bestR >= KAR_TAKIP.trailStartR) {
      const gap = bestR >= KAR_TAKIP.trailTightAtR ? KAR_TAKIP.trailTightGapR : KAR_TAKIP.trailGapR;
      lvlPct = Math.max(KAR_TAKIP.beFeeBuf, bestPct - gap * l.slPct); phase = 'IZ_SUREN';
    } else if (bestR >= KAR_TAKIP.beAtR && bestPct >= KAR_TAKIP.beMinPct) {
      lvlPct = KAR_TAKIP.beFeeBuf; phase = 'BASABAS';
    }
    if (lvlPct === null) return null;
    const L = l.side === 'LONG', curStopPct = L ? (l.stopPx - l.entryPrice) / l.entryPrice : (l.entryPrice - l.stopPx) / l.entryPrice;
    const step = lvlPct - curStopPct;
    if (step <= 1e-9 || (phase === l.stopPhase && step < KAR_TAKIP.minStepR * l.slPct)) return null;
    return { wantPx: L ? l.entryPrice * (1 + lvlPct) : l.entryPrice * (1 - lvlPct), phase, lvlPct };
  }
  // Güvenli stop taşıma: ÖNCE yeni stop borsaya konur, onaylanırsa eski stop silinir — lot asla stopsuz kalmaz; stop asla genişlemez.
  async function moveStop(l, wantPx, phase, reason) {
    if (!l || l.status !== 'OPEN' || !(wantPx > 0)) return { ok: false, reason: 'STOP_MOVE_INVALID' };
    const L = l.side === 'LONG', tick = finite(l.tickSize) || (await symInfo(l.sym))?.tickSize;
    const px = tick > 0 ? tickPx(wantPx, tick, L ? 'down' : 'up') : r4(wantPx);
    if (!(px > 0)) return { ok: false, reason: 'STOP_MOVE_TICK_INVALID' };
    if (L ? px <= l.stopPx : px >= l.stopPx) return { ok: false, reason: 'STOP_NOT_TIGHTER' };
    const refPx = finite(l.curPx) > 0 ? finite(l.curPx) : l.entryPrice;
    if (L ? px >= refPx * (1 - KAR_TAKIP.curRoomPct) : px <= refPx * (1 + KAR_TAKIP.curRoomPct)) return { ok: false, reason: 'STOP_TOO_CLOSE_TO_PRICE' };
    const creds = credentials(); if (!credentialsReady(creds)) return { ok: false, reason: 'BINANCE_CREDENTIALS_REQUIRED' };
    const nextIdx = (l.stopMoves || 0) + 1, oldAlgo = l.stopAlgoId;
    const ns = await transport.placeRunnerStop({ symbol: l.sym, side: l.side, hedgeMode: l.hedge, quantity: l.qty, triggerPrice: px, clientAlgoId: 'ANS' + l.id + 'm' + nextIdx, credentials: creds });
    if (!ns || !ns.ok) { lastError = 'stopMove: ' + String(ns?.reason || 'FAILED').slice(0, 80); return { ok: false, reason: ns?.reason || 'STOP_MOVE_FAILED' }; }
    if (oldAlgo !== null && oldAlgo !== undefined && oldAlgo !== ns.algoId) await transport.cancelAlgoOrder({ algoId: oldAlgo, credentials: creds }).catch(() => null);
    const oldPx = l.stopPx; l.stopPx = px; l.stopAlgoId = ns.algoId; l.stopPhase = phase || l.stopPhase; l.stopMoves = nextIdx; l.lastMoveAt = clock(); save();
    journal('ANLIK_STOP_TASINDI', l.sym, { id: l.id, mode: l.mode, side: l.side, from: oldPx, to: px, phase: l.stopPhase, reason, bestPct: r4((l.bestPct || 0) * 100), curPct: r4((l.curPct || 0) * 100) });
    return { ok: true, stopPx: px, phase: l.stopPhase, algoId: ns.algoId };
  }
  // R2544.216 JEV açık pozisyon kararı: EXIT_NOW anında kapatır; TIGHTEN stopu hemen sıkılaştırır; HOLD iz süren stopla tutar.
  async function applyJevAction(id, action, { now = clock(), reason = null } = {}) {
    const l = lots.get(id); if (!l || l.status !== 'OPEN') return { ok: false, reason: 'LOT_NOT_OPEN' };
    const act = String(action || '').toUpperCase();
    if (!['HOLD', 'TIGHTEN', 'EXIT_NOW'].includes(act)) return { ok: false, reason: 'JEV_ACTION_INVALID' };
    l.lastJev = { action: act, at: now, reason: reason || null }; save();
    if (act === 'EXIT_NOW') {
      const r = await closeLot(l, 'JEV_CIK');
      journal('ANLIK_JEV_CIKIS', l.sym, { id: l.id, mode: l.mode, side: l.side, action: act, ok: !!r.ok, pnlUsd: r.netUsd ?? null, sec: r.sec ?? null });
      return r;
    }
    if (act === 'TIGHTEN') {
      const L = l.side === 'LONG', curPct = Number.isFinite(l.curPct) ? l.curPct : 0, gap = KAR_TAKIP.jevTightenGapR * (l.slPct || 0.004);
      const lvlPct = curPct > KAR_TAKIP.beFeeBuf ? Math.max(KAR_TAKIP.beFeeBuf, curPct - gap) : (curPct - gap);
      const wantPx = L ? l.entryPrice * (1 + lvlPct) : l.entryPrice * (1 - lvlPct);
      const phase = lvlPct >= KAR_TAKIP.beFeeBuf ? 'IZ_SUREN' : 'JEV_SIKI';
      const r = await moveStop(l, wantPx, phase, 'JEV_TIGHTEN');
      journal('ANLIK_JEV_CIKIS', l.sym, { id: l.id, mode: l.mode, side: l.side, action: act, ok: !!r.ok, stopPx: r.stopPx ?? l.stopPx, reason: r.reason || null });
      return r;
    }
    return { ok: true, action: 'HOLD', id: l.id };
  }
  function openForJev(now = clock()) {
    return [...lots.values()].filter(l => l.status === 'OPEN' && l.profitManage === true).map(l => {
      const sl = l.slPct > 0 ? l.slPct : 0.004, curPct = Number.isFinite(l.curPct) ? l.curPct : 0, bestPct = Number.isFinite(l.bestPct) ? l.bestPct : 0;
      return { id: l.id, sym: l.sym, side: l.side, gate: l.gate, variant: l.variant, ageSec: Math.round((now - l.openedAt) / 1000),
        leverage: l.leverage, marginQuote: l.marginQuote, entry: r4(l.entryPrice), curPx: r4(l.curPx ?? l.entryPrice), stopPx: r4(l.stopPx),
        stopPhase: l.stopPhase || 'KORUMA', stopMoves: l.stopMoves || 0,
        pnlPct: r4(curPct * 100), pnlR: r4(curPct / sl), bestPct: r4(bestPct * 100), bestR: r4(bestPct / sl),
        lastJev: l.lastJev ? l.lastJev.action : null };
    });
  }
  // Yönetim: profitManage=true lotlar zorla 60 sn'de kapanmaz — anlık kâr takibiyle stop taşınır, JEV EXIT_NOW diyene ya da stop tetiklenene kadar tutulur.
  // Eski sabit süreli lotlarda (profitManage=false) süre dolunca hemen kapanır. Borsada stop çalıştıysa lot kapanmış sayılır, artan emir silinir.
  async function manage() {
    if (managing || !lots.size) return; managing = true;
    try { const now = clock();
      for (const l of [...lots.values()]) {
        if (l.status !== 'OPEN') continue;
        if (l.profitManage === true) {
          if (now - (l.lastMoveAt || 0) >= KAR_TAKIP.moveCoolMs) { const d = desiredTrail(l); if (d) await moveStop(l, d.wantPx, d.phase, 'KAR_TAKIP'); }
        } else if (now - l.openedAt >= l.maxMs && !(l.closeError && now - (l.lastTry || 0) < 2000)) {
          await closeLot(l, 'SURE'); // hata varsa 2 sn arayla yeniden
        }
      }
      if (lots.size && now - lastPosCheck >= 2000) { lastPosCheck = now; let rows = null; try { rows = await call('GET', '/fapi/v3/positionRisk', {}); } catch (e) { lastError = 'positionRisk: ' + String(e?.message || e).slice(0, 80); }
        if (Array.isArray(rows)) for (const l of [...lots.values()]) { if (l.status !== 'OPEN' || clock() - l.openedAt < 3000) continue;
          const amt = rows.filter(r => r.symbol === l.sym && (!l.hedge || r.positionSide === l.side)).reduce((a, r) => a + (finite(r.positionAmt) || 0), 0);
          if (!(l.side === 'LONG' ? amt > 0 : amt < 0)) { l.status = 'CLOSING'; await finalize(l, 'BORSA'); } } }
    } catch (e) { lastError = String(e?.message || e).slice(0, 120); }
    finally { managing = false; }
  }
  function hasOpen(sym) { const s = String(sym || '').toUpperCase(); return inflight.has(s) || [...lots.values()].some(l => l.sym === s); }
  // R2544.275 SEPET: hat kendi açık lotlarını görür ve değişen bacağı kimliğiyle kapatır (önce kapat, sonra borsadaki stop silinir — closeLot ile aynı yol)
  function list() { return [...lots.values()].filter(l => l.status === 'OPEN').map(l => ({ id: l.id, sym: l.sym, side: l.side, variant: l.variant, mode: l.mode, entryPrice: l.entryPrice, openedAt: l.openedAt, qty: l.qty })); }
  async function closeId(id, why = 'HAT_KAPATTI') { const l = lots.get(id); if (!l || l.status !== 'OPEN') return { ok: false, reason: 'LOT_NOT_OPEN' }; return closeLot(l, String(why || 'HAT_KAPATTI').slice(0, 40)); }
  function status() { const c = cfgNow(), mode = modeNow();
    let hesap = null, diger = null; try { hesap = balance(); } catch {} try { diger = lanes(); } catch {}
    return { version: EXEC_VERSION, mode, armed: armed() === true, enabled: { test: c.test, live: c.live }, activeNow: enabledNow(c) && armed() === true, gate: c.gate, marginQuote: c.marginQuote,
      autoLive: c.autoLive, liveBy: c.liveBy, hesap, digerHatlar: diger, credentials: credentialsReady(credentials()) === true,
      maxPositions: c.maxPositions, leverage: c.leverage, maxLeverage: c.maxLeverage, open: [...lots.values()].map(l => ({ id: l.id, mode: l.mode, sym: l.sym, side: l.side, variant: l.variant, entry: l.entryPrice, curPx: l.curPx ?? l.entryPrice,
        stop: l.stopPx, target: l.tpPx, qty: l.qty, leverage: l.leverage, sec: Math.round((clock() - l.openedAt) / 100) / 10, maxSec: l.profitManage ? null : l.maxMs / 1000,
        profitManage: l.profitManage === true, pnlPct: r4((l.curPct || 0) * 100), bestPct: r4((l.bestPct || 0) * 100), stopPhase: l.stopPhase || 'KORUMA', stopMoves: l.stopMoves || 0, lastJev: l.lastJev || null,
        stopOnExchange: l.stopAlgoId !== null, targetOnExchange: l.tpAlgoId !== null, status: l.status })),
      recent: recent.slice(-30).reverse(), stats: Object.fromEntries(Object.entries(stats).map(([k, s]) => [k, { n: s.n, kazananPct: s.n ? Math.round(100 * s.win / s.n) : null, brutUsd: r4(s.gross), ucretUsd: r4(s.fee), netUsd: r4(s.net) }])),
      skips: { ...skips }, lastError };
  }
  function start() { if (!autoTimers || timers.length) return; timers.push(setInterval(() => { manage(); }, 500)); for (const t of timers) t.unref?.(); }
  function stop() { for (const t of timers) clearInterval(t); timers = []; }
  return { open, manage, warm, hasOpen, list, closeId, onPrice, applyJevAction, openForJev, status, start, stop, _test: { lots, prep, closeLot, finalize, cfgNow, desiredTrail, moveStop } };
}

// R2544.212 ANLIK dersi: ana beynin ders biçimi (top3 buildLesson) + ANLIK alanları; R = net / (lot × stop mesafesi)
const ANLIK_XT = { HEDEF: 'TOP3_TAKE_PROFIT', STOP: 'TOP3_STOP', KAR_STOPU: 'TOP3_TRAILING_STOP', JEV_CIK: 'TOP3_JEV_EXIT', SURE: 'TOP3_TIME_EXIT', BORSA: 'TOP3_STOP_OR_EXTERNAL', STOP_KONAMADI: 'TOP3_SYSTEM_CLOSE' };
function buildAnlikLesson(rec, buildLesson) { const notional = (finite(rec.marginQuote) || 0) * (finite(rec.leverage) || 0), risk = notional * (finite(rec.slPct) || 0);
  const lot = { id: 'anlik-' + rec.id, symbol: rec.sym, side: rec.side, rule: 'ANLIK_' + String(rec.variant || '').slice(0, 60), mode: rec.mode, entryPrice: rec.entry, exitPrice: rec.exit, stopPct: finite(rec.slPct), tpPrice: finite(rec.tpPx), openedAt: rec.openedAt, closedAt: rec.closedAt };
  return { ...buildLesson(lot, { netPnl: rec.netUsd, rMultiple: risk > 0 ? Number((rec.netUsd / risk).toFixed(3)) : null, exitType: ANLIK_XT[rec.why] || 'TOP3_SYSTEM_CLOSE' }, null),
    lane: 'ANLIK', variant: rec.variant, gate: rec.gate, leverage: rec.leverage, leverageBy: rec.leverageBy || null, marginQuote: rec.marginQuote, feeUsd: rec.feeUsd, why: rec.why, sec: rec.sec, screenFacts: rec.facts || null }; }
module.exports = { createAnlikExecutor, EXEC_VERSION, KAR_TAKIP, filtersOf, safeLeverage, buildAnlikLesson };
