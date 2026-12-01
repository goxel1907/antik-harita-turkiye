'use strict';
// R2544.202 ANLIK ORDU (kullanıcı 30.11: "zararların nerede olduğuna odaklan; gerekirse sistemin özelliklerini kullanarak yeni strateji geliştir";
// "tek düze bakma, binbir varyasyon var trade dünyasında").
// Zarar anatomisi (30.11, 2556 gölge işlem): zararın %74'ü girişten sonraki İLK 1 SANİYEDE stopa giden işlemlerden; ters yön de kaybediyor
// (sorun yön değil, stop mesafesi + giriş şekli). Ordu bu boyutları AYNI ANDA, AYNI canlı veride, gölgede yarıştırır:
//   19 yöntem × asıl/ters × 3 stop (sabit / oynaklık×1 / oynaklık×2) × 3 hedef oranı (0,5 / 1 / 2) × 3 süre (10 sn / 60 sn / 5 dk)
//   × 3 giriş (HEMEN piyasa / BEKLE bekleyen emir / TEYİT: 2 sn bekle, ters gitmediyse piyasa) = 3078 çalışan (SCALPER OFİSİ).
// Yöntemler: dönüş, geri çekilme, defter dengesizliği, tükeniş, tasfiye dalgası dönüşü, kırılım, iğne dönüşü, VWAP dönüşü, büyük emir takibi,
//   sıkışma kırılımı, emilim (satış geliyor fiyat düşmüyor).
// LİDER (kurallar baştan sabit; şansla seçileni elemek için seçimden SONRAKİ işlemler ayrı sayılır):
//   ADAY -> TERFİ: en az 30 işlem, ücret sonrası toplam > 0 ve en iyi işlem hariç > 0.
//   TERFİ -> SÖZ: terfiden SONRA en az 20 işlem, o işlemlerde toplam > 0 ve en iyi hariç > 0.
//   SÖZ/TERFİ -> DÜŞTÜ: terfi sonrası son 30 işlemin toplamı < 0 (en az 20 işlemde). Düşen yeniden terfi etmez (bu çalışma boyunca).
// Ücret: giriş HEMEN/TEYİT taker %0,05, BEKLE maker %0,02; çıkış her zaman taker %0,05 (gerçek yürütücü gibi). İşlem 400 $.
const fs = require('fs'), path = require('path');
const ORDU_VERSION = 'R2544.206-ORDU';
const MAKER = 0.0002, TAKER = 0.0005, NOTIONAL = 400;
const RULES = { promoteN: 30, sozN: 20, dropN: 30, cooldownMs: 60e3, teyitMs: 2000, teyitAgainst: 0.5, bekleMs: 5000, minStop: 0.0015, maxStop: 0.02 };
const SIGNALS = [
  { s: 'DONUS', side: 'LONG', sl: 0.004 }, { s: 'GERICEKILME', side: 'LONG', sl: 0.004 }, { s: 'DENGESIZLIK', side: 'LONG', sl: 0.0025 }, { s: 'DENGESIZLIK', side: 'SHORT', sl: 0.0025 },
  { s: 'TUKENIS', side: 'SHORT', sl: 0.004 }, { s: 'TASFIYE', side: 'LONG', sl: 0.004 }, { s: 'TASFIYE', side: 'SHORT', sl: 0.004 },
  { s: 'KIRILIM', side: 'LONG', sl: 0.004 }, { s: 'KIRILIM', side: 'SHORT', sl: 0.004 }, { s: 'IGNE', side: 'LONG', sl: 0.005 }, { s: 'IGNE', side: 'SHORT', sl: 0.005 },
  // kullanıcı 30.11: "top 10'da bilinen ve bilinmeyen yöntemler, profesyonel scalper ofisi gibi, yüzlerce çalışan"
  { s: 'VWAP', side: 'LONG', sl: 0.004 }, { s: 'VWAP', side: 'SHORT', sl: 0.004 }, { s: 'BUYUK_EMIR', side: 'LONG', sl: 0.003 }, { s: 'BUYUK_EMIR', side: 'SHORT', sl: 0.003 },
  { s: 'SIKISMA', side: 'LONG', sl: 0.003 }, { s: 'SIKISMA', side: 'SHORT', sl: 0.003 }, { s: 'EMILIM', side: 'LONG', sl: 0.003 }, { s: 'EMILIM', side: 'SHORT', sl: 0.003 }];
const DIMS = { yon: ['ASIL', 'TERS'], stop: ['SABIT', 'OYN1', 'OYN2'], hedef: [0.5, 1, 2], sure: [10e3, 60e3, 300e3], giris: ['HEMEN', 'BEKLE', 'TEYIT'] };
const KURGU = [];
for (const b of SIGNALS) for (const yon of DIMS.yon) for (const stop of DIMS.stop) for (const hedef of DIMS.hedef) for (const sure of DIMS.sure) for (const giris of DIMS.giris) {
  const side = yon === 'ASIL' ? b.side : (b.side === 'LONG' ? 'SHORT' : 'LONG');
  KURGU.push({ id: `${b.s}_${b.side[0]}|${yon}|${stop}|H${hedef}|${sure / 1000}s|${giris}`, sig: b.s, sigSide: b.side, side, yon, stop, hedef, sure, giris, baseSl: b.sl }); }
// R2544.204 JEV DUAYEN (kullanıcı 30.11: "JEV ofis çalışanlarının duayeni olacak, son karar onun"): JEV'in kendi doğrudan girişi de bir çalışan gibi ölçülür.
const JEV_KURGU = [['L', 60e3], ['L', 300e3], ['S', 60e3], ['S', 300e3]].map(([s, sure]) => ({ id: `JEV_SIMDI_${s}|${sure / 1000}s`, sig: 'JEV', sigSide: s === 'L' ? 'LONG' : 'SHORT',
  side: s === 'L' ? 'LONG' : 'SHORT', yon: 'ASIL', stop: 'OYN2', hedef: 1, sure, giris: 'HEMEN', baseSl: 0.004, jev: true }));
const r4 = v => Number.isFinite(v) ? Number(v.toFixed(4)) : null;
const blank = () => ({ n: 0, win: 0, gross: 0, fee: 0, net: 0, best: -Infinity, phase: 'ADAY', promotedAt: null, p1n: 0, p1net: 0, oos: { n: 0, net: 0, best: -Infinity, last: [] }, iptal: 0, sozAt: null, droppedAt: null });

function createOrdu({ market, clock = () => Date.now(), dataDir = null, journal = () => {}, onOpen = null, onClose = null } = {}) {
  const dir = dataDir ? path.join(dataDir, 'anlik') : null, file = dir ? path.join(dir, 'ordu-karne.json') : null;
  const st = new Map([...KURGU, ...JEV_KURGU].map(k => [k.id, blank()])), bySig = new Map(), fired = new Map(); // fired: yöntem|yön|coin -> son tetik
  for (const k of KURGU) { const key = k.sig + '|' + k.sigSide; if (!bySig.has(key)) bySig.set(key, []); bySig.get(key).push(k); }
  if (file) try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); for (const [id, s] of Object.entries(j?.v || {})) if (st.has(id)) st.set(id, { ...blank(), ...s, best: s.best ?? -Infinity, oos: { ...blank().oos, ...(s.oos || {}), best: s.oos?.best ?? -Infinity } }); } catch {}
  const pos = new Map(), wait = new Map(), cool = new Map(); // sym -> Map(key -> lot)
  const symMap = (m, sym) => { let x = m.get(sym); if (!x) { x = new Map(); m.set(sym, x); } return x; };
  let trades = 0, lastSave = 0;
  const vol60 = (x, now) => { let h = -Infinity, l = Infinity; for (const m of x.mids) if (now - m.t <= 60e3) { if (m.m > h) h = m.m; if (m.m < l) l = m.m; } const mid = (x.bid + x.ask) / 2; return h > l && mid > 0 && now - x.mids[0].t >= 60e3 ? (h - l) / mid : null; };
  function stopDist(k, v) { if (k.stop === 'SABIT' || v === null) return k.baseSl; return Math.min(RULES.maxStop, Math.max(RULES.minStop, v * (k.stop === 'OYN1' ? 1 : 2))); }
  function openLot(k, sym, entry, feeIn, d, now) { const L = k.side === 'LONG'; const lot = { k, sym, entry, feeIn, at: now, d, tp: L ? entry * (1 + d * k.hedef) : entry * (1 - d * k.hedef), sl: L ? entry * (1 - d) : entry * (1 + d) };
    symMap(pos, sym).set(k.id, lot); if (onOpen) { try { onOpen(k, sym, lot, st.get(k.id)); } catch {} } }
  function record(k, n, gross, fee, now) { const s = st.get(k.id); s.n++; trades++; if (n > 0) s.win++; s.gross += gross; s.fee += fee; s.net += n; s.best = Math.max(s.best, n);
    if (s.phase === 'ADAY') { s.p1n++; s.p1net += n; if (s.p1n >= RULES.promoteN && s.p1net > 0 && s.p1net - Math.max(0, s.best) > 0) { s.phase = 'TERFI'; s.promotedAt = now; journal('ORDU_TERFI', null, { id: k.id, n: s.p1n, netUsd: r4(s.p1net) }); } return; }
    const o = s.oos; o.n++; o.net += n; o.best = Math.max(o.best, n); o.last.push(r4(n)); if (o.last.length > RULES.dropN) o.last.shift();
    const lastSum = o.last.reduce((a, b) => a + b, 0);
    if (s.phase !== 'DUSTU' && o.n >= RULES.sozN && lastSum < 0) { s.phase = 'DUSTU'; s.droppedAt = now; journal('ORDU_DUSTU', null, { id: k.id, oosN: o.n, oosNetUsd: r4(o.net) }); return; }
    if (s.phase === 'TERFI' && o.n >= RULES.sozN && o.net > 0 && o.net - Math.max(0, o.best) > 0) { s.phase = 'SOZ'; s.sozAt = now; journal('ORDU_SOZ', null, { id: k.id, oosN: o.n, oosNetUsd: r4(o.net) }); } }
  function close(sym, lot, exit, why, now) { const L = lot.k.side === 'LONG', q = NOTIONAL / lot.entry, gross = (L ? exit - lot.entry : lot.entry - exit) * q, fee = lot.feeIn * NOTIONAL + TAKER * exit * q;
    record(lot.k, gross - fee, gross, fee, now); if (onClose) { try { onClose(lot, gross - fee, now); } catch {} } pos.get(sym)?.delete(lot.k.id); cool.set(lot.k.id + '|' + sym, now); }
  function onPrint(sym, p, now) { const x = market.get(sym);
    const w = wait.get(sym); if (w) for (const [id, o] of [...w]) if (o.giris === 'BEKLE' && (o.k.side === 'LONG' ? p < o.price : p > o.price)) { w.delete(id); openLot(o.k, sym, o.price, MAKER, o.d, now); }
    const m = pos.get(sym); if (!m || !x) return;
    for (const lot of [...m.values()]) { const L = lot.k.side === 'LONG';
      if (L ? p >= lot.tp : p <= lot.tp) close(sym, lot, lot.tp, 'HEDEF', now);
      else if (L ? p <= lot.sl : p >= lot.sl) close(sym, lot, L ? Math.min(x.bid, p) : Math.max(x.ask, p), 'STOP', now); } }
  function tick(now, top) {
    for (const [sym, w] of wait) { const x = market.get(sym); if (!x) continue; const mid = (x.bid + x.ask) / 2;
      for (const [id, o] of [...w]) { if (now < o.due) continue; w.delete(id);
        if (o.giris === 'BEKLE') { st.get(id).iptal++; cool.set(id + '|' + sym, now); continue; }
        const L = o.k.side === 'LONG', against = L ? (o.ref - mid) / o.ref : (mid - o.ref) / o.ref; // TEYİT: 2 sn içinde ters gittiyse girme
        if (against >= RULES.teyitAgainst * o.d) { st.get(id).iptal++; cool.set(id + '|' + sym, now); continue; }
        openLot(o.k, sym, L ? x.ask : x.bid, TAKER, o.d, now); } }
    for (const [sym, m] of pos) { const x = market.get(sym); if (!x) continue; for (const lot of [...m.values()]) if (now - lot.at >= lot.k.sure) close(sym, lot, lot.k.side === 'LONG' ? x.bid : x.ask, 'SURE', now); }
    for (const sym of top) { const x = market.get(sym); if (!x || !(x.bid > 0)) continue;
      for (const [key, list] of bySig) { const [sig, sigSide] = key.split('|'); if (!market.signal(sig, sigSide, x, now)) continue; fired.set(key + '|' + sym, now);
        const P = pos.get(sym), W = wait.get(sym), mid = (x.bid + x.ask) / 2, v60 = vol60(x, now); // oynaklık sinyal başına bir kez
        for (const k of list) { if (P?.has(k.id) || W?.has(k.id) || now - (cool.get(k.id + '|' + sym) || 0) < RULES.cooldownMs) continue;
          const d = stopDist(k, v60), L = k.side === 'LONG';
          if (k.giris === 'HEMEN') openLot(k, sym, L ? x.ask : x.bid, TAKER, d, now);
          else if (k.giris === 'BEKLE') symMap(wait, sym).set(k.id, { k, giris: 'BEKLE', price: L ? x.bid : x.ask, due: now + RULES.bekleMs, d });
          else symMap(wait, sym).set(k.id, { k, giris: 'TEYIT', ref: mid, due: now + RULES.teyitMs, d }); } } }
    if (file && now - lastSave >= 60e3) { lastSave = now; save(now); } }
  function save(now = clock()) { if (!file) return; try { fs.mkdirSync(path.dirname(file), { recursive: true });
    const v = {}; for (const [id, s] of st) if (s.n || s.iptal) v[id] = { ...s, best: Number.isFinite(s.best) ? s.best : null, oos: { ...s.oos, best: Number.isFinite(s.oos.best) ? s.oos.best : null } };
    fs.writeFileSync(file + '.tmp', JSON.stringify({ version: ORDU_VERSION, savedAt: new Date(now).toISOString(), v })); fs.renameSync(file + '.tmp', file); } catch {} }
  const isSoz = id => st.get(id)?.phase === 'SOZ';
  // R2544.204 DUAYEN MENÜSÜ: JEV'e sunulan en iyi oyun planları (yalnız piyasa emirli = yürütücüyle aynı). Önce SÖZ (seçimden sonra artı), sonra
  // ücret sonrası işlem başı en iyiler (en az 50 işlem). Çeşitlilik: aynı yöntem-yönden en çok 2; mümkünse hem AL hem SAT. Her planın karnesi ve şu an tetikte olduğu coinler.
  // R2544.206 (kullanıcı 01.12: "binlerce ofis çalışanı için bu saçma"): menü BOŞ KALMAZ ve süzgeç JEV'in yerine karar vermez. Ücret sonrası işlem başı
  // karnesi en iyi çalışanlar (en az 50 işlem, piyasa emirli), fazı ne olursa olsun (SÖZ / terfi / aday / düştü) karneleriyle JEV'e gider; seçen JEV'dir.
  // (Hata: R2544.204 menüsü yalnız SÖZ/artıyı alıyor, düşeni kalıcı dışlıyordu -> 01.12 sabahı menü boş, JEV her coinde 'girme'.)
  function menu(limit = 8, now = clock()) { const rows = [...st.entries()].filter(([id, s]) => KURGU_BY[id] && KURGU_BY[id].giris !== 'BEKLE' && s.n >= 50);
    const score = ([, s]) => s.net / s.n; rows.sort((a, b) => score(b) - score(a)); const out = [], fam = {};
    const take = r => { const k = KURGU_BY[r[0]], f = k.sig + '_' + k.side; if ((fam[f] || 0) >= 2 || out.length >= limit) return; fam[f] = (fam[f] || 0) + 1; out.push(r); };
    for (const r of rows) take(r); for (const side of ['LONG', 'SHORT']) if (!out.some(([id]) => KURGU_BY[id].side === side)) { const r = rows.find(([id]) => KURGU_BY[id].side === side); if (r) { if (out.length >= limit) out.pop(); out.push(r); } }
    return out.map(([id, s], i) => { const k = KURGU_BY[id]; return { key: 'P' + (i + 1), id, side: k.side, method: k.sig + '_' + k.sigSide[0], mirror: k.yon === 'TERS', stop: k.stop, targetX: k.hedef, holdSec: k.sure / 1000, entry: k.giris,
      phase: s.phase, n: s.n, netUsd: r4(s.net), perTradeUsd: r4(s.net / s.n), winPct: Math.round(100 * s.win / s.n), afterSelection: s.promotedAt ? { n: s.oos.n, netUsd: r4(s.oos.net), last30Usd: r4((s.oos.last || []).reduce((a, b) => a + b, 0)) } : null,
      firingNow: [...fired.entries()].filter(([key, t]) => key.startsWith(k.sig + '|' + k.sigSide + '|') && now - t <= 60e3).map(([key]) => key.split('|')[2].replace(/USDT$/, '')) }; }); }
  // JEV'in kendi doğrudan girişi ("şimdi gir"): piyasa emri, stop 2×oynaklık, hedef 1× stop, 60 sn ya da 5 dk
  function openNow(id, sym, now = clock()) { const k = JEV_KURGU.find(x => x.id === id), x = market.get(sym); if (!k || !x || !(x.bid > 0)) return false; if (pos.get(sym)?.has(k.id)) return false;
    const L = k.side === 'LONG'; openLot(k, sym, L ? x.ask : x.bid, TAKER, stopDist(k, vol60(x, now)), now); return true; }
  function row(id, s) { return { id, faz: s.phase, n: s.n, kazananPct: s.n ? Math.round(100 * s.win / s.n) : null, netUsd: r4(s.net), ucretUsd: r4(s.fee), ilkN: s.p1n, ilkNetUsd: r4(s.p1net),
    sonraN: s.oos.n, sonraNetUsd: r4(s.oos.net), sonraEnIyiHaricUsd: s.oos.n ? r4(s.oos.net - Math.max(0, s.oos.best)) : null, iptal: s.iptal }; }
  function status(limit = 15) { const all = [...st.entries()].filter(([id]) => KURGU_BY[id]), /* JEV kendisi ayrı: jevKendisi() */ traded = all.filter(([, s]) => s.n > 0), ph = p => all.filter(([, s]) => s.phase === p);
    const sel = all.filter(([, s]) => s.promotedAt), oosN = sel.reduce((a, [, s]) => a + s.oos.n, 0), oosNet = sel.reduce((a, [, s]) => a + s.oos.net, 0);
    const dim = (name, f) => Object.fromEntries([...new Set(KURGU.map(f))].map(val => { const xs = traded.filter(([id]) => f(KURGU_BY[id]) === val); const n = xs.reduce((a, [, s]) => a + s.n, 0), net = xs.reduce((a, [, s]) => a + s.net, 0);
      return [String(val), { n, netUsd: r4(net), islemBasiUsd: n ? r4(net / n) : null, artidaKurgu: xs.filter(([, s]) => s.net > 0).length, kurgu: xs.length }]; }));
    return { version: ORDU_VERSION, kurgu: KURGU.length, kurallar: RULES, islem: trades, acik: [...pos.values()].reduce((a, m) => a + m.size, 0), bekleyen: [...wait.values()].reduce((a, m) => a + m.size, 0),
      islemYapan: traded.length, artida: traded.filter(([, s]) => s.net > 0).length, aday: ph('ADAY').length, terfi: ph('TERFI').length, soz: ph('SOZ').length, dustu: ph('DUSTU').length,
      secilenlerSonra: { kurgu: sel.length, n: oosN, netUsd: r4(oosNet), not: 'terfi edenlerin terfiden SONRAKİ toplamı: eksideyse seçim şanstı' },
      boyutlar: { sinyal: dim('sinyal', k => k.sig + '_' + k.sigSide[0]), yon: dim('yon', k => k.yon), stop: dim('stop', k => k.stop), hedef: dim('hedef', k => 'H' + k.hedef), sure: dim('sure', k => k.sure / 1000 + 's'), giris: dim('giris', k => k.giris) },
      sozler: ph('SOZ').map(([id, s]) => row(id, s)).sort((a, b) => b.sonraNetUsd - a.sonraNetUsd).slice(0, limit),
      terfiler: ph('TERFI').map(([id, s]) => row(id, s)).sort((a, b) => b.sonraNetUsd - a.sonraNetUsd).slice(0, limit),
      enIyi: traded.map(([id, s]) => row(id, s)).sort((a, b) => b.netUsd - a.netUsd).slice(0, limit), enKotu: traded.map(([id, s]) => row(id, s)).sort((a, b) => a.netUsd - b.netUsd).slice(0, 5) }; }
  function karne(limit = 8) { const s = status(limit); return { note: 'army of ' + s.kurgu + ' rule variants measured forward; SOZ = profitable both before AND after promotion (after-fee USD per 400 USD trade)',
    soz: s.sozler.map(r => ({ id: r.id, afterN: r.sonraN, afterNetUsd: r.sonraNetUsd })), promotedAfterTotal: s.secilenlerSonra }; }
  function jevKendisi() { return JEV_KURGU.map(k => row(k.id, st.get(k.id))); }
  return { tick, onPrint, status, karne, isSoz, save, menu, openNow, jevKendisi, _test: { st, pos, wait, record, fired } };
}
const KURGU_BY = Object.fromEntries(KURGU.map(k => [k.id, k]));
module.exports = { createOrdu, KURGU, JEV_KURGU, RULES, ORDU_VERSION, SIGNALS };
