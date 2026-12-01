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
const ORDU_VERSION = 'R2544.213-ORDU';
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
// R2544.207 İŞE ALIM (kullanıcı 01.12: "kötü giden çalışanların yerine karnesi en iyi çalışanların ayarlarından türeyen daha liyakatli yeni çalışanlar
// işe alınsın; her yeni çalışan sıfırdan ölçülür; liyakatli ve özgeçmişi iyi olduğu için en az 20-30 işlemden sonra JEV'in listesine aday olur").
// Saatte bir: en az 200 işlemi olup ekside kalan en kötüler (SÖZ ve JEV'in listesindekiler hariç) emekli olur; yerlerine karnesi en iyi 10 çalışandan
// TEK ayarı değiştirilmiş yeni çalışanlar alınır (tutma süresi, stop çarpanı, hedef, giriş). Yeni çalışanın özgeçmişi = ebeveyninin karnesi; kendi karnesi sıfırdan.
// JEV'in listesi: 8 kanıtlanmış (en az 50 işlem) + en çok 4 yeni çalışan (en az 30 işlem, özgeçmişiyle) — şanslı çırak kanıtlanmışın yerini kapmasın.
const HR = { everyMs: 3600e3, fireMinN: 200, fireMax: 20, parentMinN: 100, parentTop: 10, newMinN: 30, newSlots: 4,
  sure: [10e3, 30e3, 60e3, 120e3, 180e3, 300e3, 600e3], stop: ['OYN0.5', 'OYN0.75', 'OYN1', 'OYN1.5', 'OYN2', 'OYN3'], hedef: [0.5, 0.75, 1, 1.5, 2, 3] };
// R2544.213 KOLTUK LİGİ (kullanıcı 01.12: "işe alınan başarılılar daha başarılı olmak için çok çalışmalı; işten atılma tehdidi, yerini kaybetme korkusu;
// alttan gelenlerin de koltuğu kapma isteği"). Çalışan bir kuraldır, korkmaz; lig SEÇER. Koltuğun ölçüsü koltuğa oturduktan SONRAKİ sonuçtur:
// ömür boyu biriken toplam koltuğu korumaz (01.12 14:38: JEV listesindeki 8 koltuğun 6'sı son 30 işlemde eksiydi, koltuğu ömür toplamıyla tutuyordu).
// Eşikler baştan sabit: 8 koltuk; başlangıçta JEV listesindeki kanıtlanmış 8 (eski liste) oturur. Saatte bir: koltukta en az 20 işlem yapmış ve
// koltuktaki son 30 işlemi en kötü olan çalışan; son 30 işlemi ondan iyi VE artıda olan, en az 50 işlemli, son 24 saatte çalışmış en iyi adayla yer
// değiştirir (saatte en çok 2; aynı yöntem-yönden en çok 2 koltuk; boş koltuk artıdaki en iyi adayla dolar). Düşen kalıcı dışlanmaz, yeniden aday olur
// (faz önemli değil). Koltuktaki çalışan emekli edilmez. JEV'in listesi DEĞİŞMEZ: lig gölgede eski listeyle yarışır (politika kapıları LIG / LISTE).
const LIG = { seats: 8, everyMs: 3600e3, minSeatN: 20, formN: 30, formMinN: 20, minN: 50, freshMs: 24 * 3600e3, maxSwaps: 2, famMax: 2, listeMs: 60e3 };
const kidOf = k => `${k.sig}_${k.sigSide[0]}|${k.yon}|${k.stop}|H${k.hedef}|${k.sure / 1000}s|${k.giris}`;
const r4 = v => Number.isFinite(v) ? Number(v.toFixed(4)) : null;
const blank = () => ({ n: 0, win: 0, gross: 0, fee: 0, net: 0, best: -Infinity, phase: 'ADAY', promotedAt: null, p1n: 0, p1net: 0, oos: { n: 0, net: 0, best: -Infinity, last: [] }, iptal: 0, sozAt: null, droppedAt: null, son: [], lastAt: null });

function createOrdu({ market, clock = () => Date.now(), dataDir = null, journal = () => {}, onOpen = null, onClose = null, protectedIds = [] } = {}) {
  const korunan = new Set(protectedIds); // R2544.211: sağdaki sanal cüzdanın çalışanı (Bulgu) emekli edilmez
  const dir = dataDir ? path.join(dataDir, 'anlik') : null, file = dir ? path.join(dir, 'ordu-karne.json') : null;
  const st = new Map([...KURGU, ...JEV_KURGU].map(k => [k.id, blank()])), bySig = new Map(), fired = new Map(); // fired: yöntem|yön|coin -> son tetik
  for (const k of KURGU) { const key = k.sig + '|' + k.sigSide; if (!bySig.has(key)) bySig.set(key, []); bySig.get(key).push(k); }
  // R2544.207: her ofisin kendi çalışan listesi (işe alınanlar eklenir, emekliler tetiklenmez)
  const KB = Object.assign({}, KURGU_BY), retired = new Set(), hires = [], hrLog = []; let lastHr = clock();
  function addHire(spec) { if (!spec || KB[spec.id]) return false; KB[spec.id] = spec; hires.push(spec); if (!st.has(spec.id)) st.set(spec.id, blank());
    const key = spec.sig + '|' + spec.sigSide; if (!bySig.has(key)) bySig.set(key, []); bySig.get(key).push(spec); return true; }
  function retire(id) { if (!KB[id] || retired.has(id)) return false; retired.add(id); const k = KB[id], key = k.sig + '|' + k.sigSide, l = bySig.get(key); if (l) bySig.set(key, l.filter(x => x.id !== id)); return true; }
  // R2544.213 koltuk ligi durumu (diskte ordu-karne.json içinde 'lig')
  const seats = [], ligLog = []; let ligStart = null, lastLig = 0, ligSwaps = 0, liste = { at: -Infinity, ids: new Set() };
  function ligLoad(L) { if (!L || typeof L !== 'object') return;
    for (const x of Array.isArray(L.seats) ? L.seats : []) if (x && KB[x.id] && !retired.has(x.id) && !seats.some(q => q.id === x.id) && seats.length < LIG.seats)
      seats.push({ id: x.id, at: Number(x.at) || clock(), n: Number(x.n) || 0, win: Number(x.win) || 0, net: Number(x.net) || 0, son: Array.isArray(x.son) ? x.son.filter(Number.isFinite).slice(-LIG.formN) : [] });
    if (Array.isArray(L.log)) ligLog.push(...L.log.slice(-60)); if (Number.isFinite(L.startedAt)) ligStart = L.startedAt; if (Number.isFinite(L.lastLig)) lastLig = L.lastLig; if (Number.isFinite(L.swaps)) ligSwaps = L.swaps; }
  if (file) try { const j0 = JSON.parse(fs.readFileSync(file, 'utf8')); for (const h of Array.isArray(j0?.hires) ? j0.hires : []) addHire(h); for (const id of Array.isArray(j0?.retired) ? j0.retired : []) retire(id);
    if (Array.isArray(j0?.hrLog)) hrLog.push(...j0.hrLog.slice(-100)); if (Number.isFinite(j0?.lastHr)) lastHr = j0.lastHr; ligLoad(j0?.lig); } catch {}
  if (file) try { const j = JSON.parse(fs.readFileSync(file, 'utf8')); for (const [id, s] of Object.entries(j?.v || {})) if (st.has(id)) st.set(id, { ...blank(), ...s, best: s.best ?? -Infinity, oos: { ...blank().oos, ...(s.oos || {}), best: s.oos?.best ?? -Infinity } }); } catch {}
  // R2544.213: her çalışanın son 30 işlemi (koltuk adaylığı). Eski dosyada yoksa seçilenlerin son 30'u (oos.last) zaten en son işlemleridir.
  for (const s of st.values()) if (!Array.isArray(s.son) || !s.son.length) s.son = Array.isArray(s.oos?.last) ? s.oos.last.filter(Number.isFinite).slice(-LIG.formN) : [];
  const pos = new Map(), wait = new Map(), cool = new Map(); // sym -> Map(key -> lot)
  const symMap = (m, sym) => { let x = m.get(sym); if (!x) { x = new Map(); m.set(sym, x); } return x; };
  let trades = 0, lastSave = 0;
  const vol60 = (x, now) => { let h = -Infinity, l = Infinity; for (const m of x.mids) if (now - m.t <= 60e3) { if (m.m > h) h = m.m; if (m.m < l) l = m.m; } const mid = (x.bid + x.ask) / 2; return h > l && mid > 0 && now - x.mids[0].t >= 60e3 ? (h - l) / mid : null; };
  function stopDist(k, v) { if (k.stop === 'SABIT' || v === null) return k.baseSl; const mult = Number(String(k.stop).slice(3)) || 1; return Math.min(RULES.maxStop, Math.max(RULES.minStop, v * mult)); }
  function openLot(k, sym, entry, feeIn, d, now) { const L = k.side === 'LONG'; const lot = { k, sym, entry, feeIn, at: now, d, tp: L ? entry * (1 + d * k.hedef) : entry * (1 - d * k.hedef), sl: L ? entry * (1 - d) : entry * (1 + d) };
    symMap(pos, sym).set(k.id, lot); if (onOpen) { try { onOpen(k, sym, lot, st.get(k.id)); } catch {} } }
  function record(k, n, gross, fee, now) { const s = st.get(k.id); s.n++; trades++; if (n > 0) s.win++; s.gross += gross; s.fee += fee; s.net += n; s.best = Math.max(s.best, n);
    if (!Array.isArray(s.son)) s.son = []; s.son.push(r4(n)); if (s.son.length > LIG.formN) s.son.shift(); s.lastAt = now; ligRecord(k.id, n); // R2544.213
    if (s.phase === 'ADAY') { s.p1n++; s.p1net += n; if (s.p1n >= RULES.promoteN && s.p1net > 0 && s.p1net - Math.max(0, s.best) > 0) { s.phase = 'TERFI'; s.promotedAt = now; journal('ORDU_TERFI', null, { id: k.id, n: s.p1n, netUsd: r4(s.p1net) }); } return; }
    const o = s.oos; o.n++; o.net += n; o.best = Math.max(o.best, n); o.last.push(r4(n)); if (o.last.length > RULES.dropN) o.last.shift();
    const lastSum = o.last.reduce((a, b) => a + b, 0);
    if (s.phase !== 'DUSTU' && o.n >= RULES.sozN && lastSum < 0) { s.phase = 'DUSTU'; s.droppedAt = now; journal('ORDU_DUSTU', null, { id: k.id, oosN: o.n, oosNetUsd: r4(o.net) }); return; }
    if (s.phase === 'TERFI' && o.n >= RULES.sozN && o.net > 0 && o.net - Math.max(0, o.best) > 0) { s.phase = 'SOZ'; s.sozAt = now; journal('ORDU_SOZ', null, { id: k.id, oosN: o.n, oosNetUsd: r4(o.net) }); } }
  function close(sym, lot, exit, why, now) { const L = lot.k.side === 'LONG', q = NOTIONAL / lot.entry, gross = (L ? exit - lot.entry : lot.entry - exit) * q, fee = lot.feeIn * NOTIONAL + TAKER * exit * q;
    record(lot.k, gross - fee, gross, fee, now); if (onClose) { try { onClose(lot, gross - fee, now, { exit, why, gross, fee }); } catch {} } pos.get(sym)?.delete(lot.k.id); cool.set(lot.k.id + '|' + sym, now); }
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
        for (const k of list) { if (retired.has(k.id) || P?.has(k.id) || W?.has(k.id) || now - (cool.get(k.id + '|' + sym) || 0) < RULES.cooldownMs) continue;
          const d = stopDist(k, v60), L = k.side === 'LONG';
          if (k.giris === 'HEMEN') openLot(k, sym, L ? x.ask : x.bid, TAKER, d, now);
          else if (k.giris === 'BEKLE') symMap(wait, sym).set(k.id, { k, giris: 'BEKLE', price: L ? x.bid : x.ask, due: now + RULES.bekleMs, d });
          else symMap(wait, sym).set(k.id, { k, giris: 'TEYIT', ref: mid, due: now + RULES.teyitMs, d }); } } }
    if (now - lastHr >= HR.everyMs) { lastHr = now; try { hrCycle(now); } catch {} }
    if (now - lastLig >= LIG.everyMs) { try { ligCycle(now); } catch {} } // R2544.213 koltuk ligi: ilk turda eski listenin 8'i oturur, sonra saatte bir
    if (file && now - lastSave >= 60e3) { lastSave = now; save(now); } }
  // İşe alım turu: önce kaç yeni çalışan alınabileceği bulunur, sonra o kadar kötü giden emekli olur (ofis küçülmez, büyümez)
  function hrCycle(now = clock()) {
    const active = id => KB[id] && !retired.has(id) && !KB[id].jev, per = ([, s]) => s.net / s.n, menuIds = new Set(menu(8, now).map(m => m.id));
    const parents = [...st.entries()].filter(([id, s]) => active(id) && KB[id].giris !== 'BEKLE' && s.n >= HR.parentMinN && s.net > 0).sort((a, b) => per(b) - per(a)).slice(0, HR.parentTop);
    const bad = [...st.entries()].filter(([id, s]) => active(id) && !korunan.has(id) && s.n >= HR.fireMinN && s.net < 0 && s.phase !== 'SOZ' && !menuIds.has(id) && !seats.some(x => x.id === id)).sort((a, b) => per(a) - per(b));
    const want = Math.min(HR.fireMax, bad.length), out = [];
    for (let round = 0; out.length < want && round < 40; round++) for (const [pid, ps] of parents) { if (out.length >= want) break; const p = KB[pid];
      const dims = [HR.sure.filter(v => v !== p.sure).map(v => ({ sure: v })), HR.stop.filter(v => v !== p.stop).map(v => ({ stop: v })), HR.hedef.filter(v => v !== p.hedef).map(v => ({ hedef: v })), [p.giris === 'HEMEN' ? { giris: 'TEYIT' } : { giris: 'HEMEN' }]];
      const opts = []; for (let q = 0; q < 8; q++) for (const d of dims) if (d[q]) opts.push(d[q]); // ayarlar sırayla: süre, stop, hedef, giriş
      const m = opts[round]; if (!m) continue; const spec = { ...p, ...m, cv: undefined, gen: (p.gen || 0) + 1 }; spec.id = kidOf(spec); if (KB[spec.id] || out.some(x => x.id === spec.id)) continue;
      spec.cv = { parent: pid, parentN: ps.n, parentPerTradeUsd: r4(per([pid, ps])), parentPhase: ps.phase, parentAfterSelection: ps.promotedAt ? { n: ps.oos.n, netUsd: r4(ps.oos.net) } : null }; spec.hiredAt = now; out.push(spec); }
    const fired = bad.slice(0, out.length).map(([id, s]) => ({ id, n: s.n, perTradeUsd: r4(per([id, s])) }));
    for (const f of fired) { retire(f.id); hrLog.push({ t: now, type: 'EMEKLI', id: f.id, n: f.n, perTradeUsd: f.perTradeUsd }); }
    for (const h of out) { addHire(h); hrLog.push({ t: now, type: 'ALIM', id: h.id, parent: h.cv.parent, parentPerTradeUsd: h.cv.parentPerTradeUsd }); }
    while (hrLog.length > 100) hrLog.shift();
    if (out.length || fired.length) journal('ORDU_ISE_ALIM', null, { alinan: out.map(h => ({ id: h.id, ebeveyn: h.cv.parent, ebeveynIslemBasiUsd: h.cv.parentPerTradeUsd })), emekli: fired });
    return { alinan: out.length, emekli: fired.length }; }
  // R2544.213 KOLTUK LİGİ (bkz. LIG). Koltuktakinin ölçüsü koltuktaki son 30 işlemi; adayınki kendi son 30 işlemi (en az 20).
  const formOf = x => (x.son || []).reduce((a, b) => a + b, 0), famOf = id => KB[id].sig + '_' + KB[id].side, newSeat = (id, now) => ({ id, at: now, n: 0, win: 0, net: 0, son: [] });
  function ligRecord(id, n) { const x = seats.find(q => q.id === id); if (!x) return; x.n++; x.net += n; if (n > 0) x.win++; x.son.push(r4(n)); if (x.son.length > LIG.formN) x.son.shift(); }
  // eski liste = JEV'e giden listenin kanıtlanmış 8'i (yeni işe alınanlar hariç); dakikada bir hesaplanır
  function listeIds(now = clock()) { if (now - liste.at >= LIG.listeMs || now < liste.at) liste = { at: now, ids: new Set(menu(LIG.seats, now).filter(m => m.group !== 'YENI').map(m => m.id)) }; return liste.ids; }
  function adaylar(now = clock()) { return [...st.entries()].filter(([id, s]) => KB[id] && !retired.has(id) && !KB[id].jev && KB[id].giris !== 'BEKLE' && s.n >= LIG.minN && (s.son || []).length >= LIG.formMinN
      && Number.isFinite(s.lastAt) && now - s.lastAt <= LIG.freshMs && !seats.some(x => x.id === id)).map(([id, s]) => ({ id, s, form: formOf(s) })).sort((a, b) => b.form - a.form); }
  function ligCycle(now = clock()) { const out = [];
    for (let i = seats.length - 1; i >= 0; i--) if (!KB[seats[i].id] || retired.has(seats[i].id)) out.push({ t: now, type: 'BOSALDI', id: seats.splice(i, 1)[0].id });
    if (ligStart === null) { ligStart = now; for (const id of listeIds(now)) if (seats.length < LIG.seats && !seats.some(x => x.id === id)) seats.push(newSeat(id, now)); out.push({ t: now, type: 'BASLADI', ids: seats.map(x => x.id) }); }
    const cands = adaylar(now).filter(c => c.form > 0), fam = skip => { const f = {}; for (const x of seats) if (x !== skip) f[famOf(x.id)] = (f[famOf(x.id)] || 0) + 1; return f; };
    while (seats.length < LIG.seats) { const f = fam(null), i = cands.findIndex(c => (f[famOf(c.id)] || 0) < LIG.famMax); if (i < 0) break; const c = cands.splice(i, 1)[0];
      seats.push(newSeat(c.id, now)); out.push({ t: now, type: 'GIRDI', id: c.id, son30Usd: r4(c.form), neden: 'BOS_KOLTUK' }); }
    let swaps = 0; const hold = seats.filter(x => x.n >= LIG.minSeatN).sort((a, b) => formOf(a) - formOf(b));
    for (const h of hold) { if (swaps >= LIG.maxSwaps) break; const hf = formOf(h), f = fam(h), i = cands.findIndex(c => c.form > hf && (f[famOf(c.id)] || 0) < LIG.famMax); if (i < 0) continue;
      const c = cands.splice(i, 1)[0]; seats[seats.indexOf(h)] = newSeat(c.id, now); swaps++; ligSwaps++;
      out.push({ t: now, type: 'DUSTU', id: h.id, koltuktaN: h.n, koltuktaNetUsd: r4(h.net), son30Usd: r4(hf), yerine: c.id }, { t: now, type: 'GIRDI', id: c.id, son30Usd: r4(c.form), neden: 'GECTI', yerine: h.id }); }
    lastLig = now; if (out.length) { ligLog.push(...out); while (ligLog.length > 60) ligLog.shift(); journal('ORDU_LIG', null, { olaylar: out, koltuklar: seats.map(x => x.id) }); }
    return { degisim: swaps, olay: out.length, koltuk: seats.length }; }
  function ligStatus(now = clock()) { const lid = listeIds(now);
    return { kurallar: LIG, baslangic: ligStart ? new Date(ligStart).toISOString() : null, sonTur: lastLig ? new Date(lastLig).toISOString() : null, degisim: ligSwaps,
      koltuklar: seats.map((x, i) => { const s = st.get(x.id) || blank(); return { koltuk: i + 1, id: x.id, oturdu: new Date(x.at).toISOString(), koltuktaN: x.n, koltuktaNetUsd: r4(x.net), koltuktaSon30Usd: r4(formOf(x)),
        kazananPct: x.n ? Math.round(100 * x.win / x.n) : null, omurN: s.n, omurIslemBasiUsd: s.n ? r4(s.net / s.n) : null, faz: s.phase, eskiListede: lid.has(x.id) }; }),
      eskiListe: [...lid], adaylar: adaylar(now).slice(0, 5).map(a => ({ id: a.id, son30Usd: r4(a.form), n: a.s.n, faz: a.s.phase })), sonOlaylar: ligLog.slice(-20).reverse() }; }
  function save(now = clock()) { if (!file) return; try { fs.mkdirSync(path.dirname(file), { recursive: true });
    const v = {}; for (const [id, s] of st) if (s.n || s.iptal) v[id] = { ...s, best: Number.isFinite(s.best) ? s.best : null, oos: { ...s.oos, best: Number.isFinite(s.oos.best) ? s.oos.best : null } };
    fs.writeFileSync(file + '.tmp', JSON.stringify({ version: ORDU_VERSION, savedAt: new Date(now).toISOString(), v, hires, retired: [...retired], hrLog, lastHr, lig: { seats, log: ligLog, startedAt: ligStart, lastLig, swaps: ligSwaps } })); fs.renameSync(file + '.tmp', file); } catch {} }
  const isSoz = id => st.get(id)?.phase === 'SOZ';
  // R2544.204 DUAYEN MENÜSÜ: JEV'e sunulan en iyi oyun planları (yalnız piyasa emirli = yürütücüyle aynı). Önce SÖZ (seçimden sonra artı), sonra
  // ücret sonrası işlem başı en iyiler (en az 50 işlem). Çeşitlilik: aynı yöntem-yönden en çok 2; mümkünse hem AL hem SAT. Her planın karnesi ve şu an tetikte olduğu coinler.
  // R2544.206 (kullanıcı 01.12: "binlerce ofis çalışanı için bu saçma"): menü BOŞ KALMAZ ve süzgeç JEV'in yerine karar vermez. Ücret sonrası işlem başı
  // karnesi en iyi çalışanlar (en az 50 işlem, piyasa emirli), fazı ne olursa olsun (SÖZ / terfi / aday / düştü) karneleriyle JEV'e gider; seçen JEV'dir.
  // (Hata: R2544.204 menüsü yalnız SÖZ/artıyı alıyor, düşeni kalıcı dışlıyordu -> 01.12 sabahı menü boş, JEV her coinde 'girme'.)
  // R2544.211 (kullanıcı 01.12: "önerini yap, sağ taraftaki performans bozulmadan"): 4 işlem başına en iyi + 4 TOPLAMDA en çok kazandıran
  // (sık ve istikrarlı çalışanlar, ör. sağdaki Bulgu) + en çok 4 yeni. Her grupta aynı yöntem-yönden en çok 2. Önceki tek ölçü (işlem başı) sık çalışanı dışlıyordu.
  function menu(limit = 8, now = clock()) { const rows = [...st.entries()].filter(([id, s]) => KB[id] && !retired.has(id) && KB[id].giris !== 'BEKLE' && s.n >= 50);
    const score = ([, s]) => s.net / s.n, out = [], half = Math.max(1, Math.floor(limit / 2));
    const pick = (sorted, n, grup) => { const fam = {}; let c = 0; for (const r of sorted) { if (c >= n) break; if (out.some(o => o[0] === r[0])) continue; const k = KB[r[0]], f = k.sig + '_' + k.side; if ((fam[f] || 0) >= 2) continue; fam[f] = (fam[f] || 0) + 1; r.grup = grup; out.push(r); c++; } };
    pick([...rows].sort((a, b) => score(b) - score(a)), half, 'ISLEM_BASI'); pick([...rows].sort((a, b) => b[1].net - a[1].net), limit - half, 'TOPLAM'); for (const side of ['LONG', 'SHORT']) if (!out.some(([id]) => KB[id].side === side)) { const r = rows.find(([id]) => KB[id].side === side); if (r) { if (out.length >= limit) out.pop(); out.push(r); } }
    // R2544.207 yeni işe alınanlar: en az 30 işlem, ayrı en çok 4 yer (özgeçmişiyle)
    const yeni = [...st.entries()].filter(([id, s]) => KB[id] && KB[id].cv && !retired.has(id) && s.n >= HR.newMinN && s.n < 50 && KB[id].giris !== 'BEKLE').sort((a, b) => score(b) - score(a)).slice(0, HR.newSlots);
    for (const r of yeni) out.push(r);
    return out.map((r, i) => { const [id, s] = r, k = KB[id]; return { key: 'P' + (i + 1), id, group: r.grup || (k.cv && s.n < 50 ? 'YENI' : null), side: k.side, newHire: !!k.cv && s.n < 50, cv: k.cv || null, method: k.sig + '_' + k.sigSide[0], mirror: k.yon === 'TERS', stop: k.stop, targetX: k.hedef, holdSec: k.sure / 1000, entry: k.giris,
      phase: s.phase, n: s.n, netUsd: r4(s.net), perTradeUsd: r4(s.net / s.n), winPct: Math.round(100 * s.win / s.n), afterSelection: s.promotedAt ? { n: s.oos.n, netUsd: r4(s.oos.net), last30Usd: r4((s.oos.last || []).reduce((a, b) => a + b, 0)) } : null,
      firingNow: [...fired.entries()].filter(([key, t]) => key.startsWith(k.sig + '|' + k.sigSide + '|') && now - t <= 60e3).map(([key]) => key.split('|')[2].replace(/USDT$/, '')) }; }); }
  // JEV'in kendi doğrudan girişi ("şimdi gir"): piyasa emri, stop 2×oynaklık, hedef 1× stop, 60 sn ya da 5 dk
  function openNow(id, sym, now = clock()) { const k = JEV_KURGU.find(x => x.id === id), x = market.get(sym); if (!k || !x || !(x.bid > 0)) return false; if (pos.get(sym)?.has(k.id)) return false;
    const L = k.side === 'LONG'; openLot(k, sym, L ? x.ask : x.bid, TAKER, stopDist(k, vol60(x, now)), now); return true; }
  function row(id, s) { return { id, faz: s.phase, n: s.n, kazananPct: s.n ? Math.round(100 * s.win / s.n) : null, netUsd: r4(s.net), ucretUsd: r4(s.fee), ilkN: s.p1n, ilkNetUsd: r4(s.p1net),
    sonraN: s.oos.n, sonraNetUsd: r4(s.oos.net), sonraEnIyiHaricUsd: s.oos.n ? r4(s.oos.net - Math.max(0, s.oos.best)) : null, iptal: s.iptal }; }
  function status(limit = 15) { const all = [...st.entries()].filter(([id]) => KB[id]), /* JEV kendisi ayrı: jevKendisi() */ traded = all.filter(([, s]) => s.n > 0), ph = p => all.filter(([, s]) => s.phase === p);
    const sel = all.filter(([, s]) => s.promotedAt), oosN = sel.reduce((a, [, s]) => a + s.oos.n, 0), oosNet = sel.reduce((a, [, s]) => a + s.oos.net, 0);
    const dim = (name, f) => Object.fromEntries([...new Set(KURGU.map(f))].map(val => { const xs = traded.filter(([id]) => f(KB[id]) === val); const n = xs.reduce((a, [, s]) => a + s.n, 0), net = xs.reduce((a, [, s]) => a + s.net, 0);
      return [String(val), { n, netUsd: r4(net), islemBasiUsd: n ? r4(net / n) : null, artidaKurgu: xs.filter(([, s]) => s.net > 0).length, kurgu: xs.length }]; }));
    const aktif = Object.keys(KB).filter(id => !retired.has(id) && !KB[id].jev).length, kids = [...st.entries()].filter(([id, s]) => KB[id]?.cv && s.n >= 10);
    return { version: ORDU_VERSION, kurgu: aktif, ik: { kurallar: { saatlik: true, emekliEnAzIslem: HR.fireMinN, enCokEmekli: HR.fireMax, ebeveynEnAzIslem: HR.parentMinN, yeniListeyeIslem: HR.newMinN, yeniYer: HR.newSlots },
      iseAlinan: hires.length, emekli: retired.size, sonOlaylar: hrLog.slice(-40).reverse(),
      enIyiYeniler: kids.sort((a, b) => b[1].net / b[1].n - a[1].net / a[1].n).slice(0, 6).map(([id, s]) => ({ id, n: s.n, perTradeUsd: r4(s.net / s.n), ebeveyn: KB[id].cv.parent, ebeveynIslemBasiUsd: KB[id].cv.parentPerTradeUsd })) }, kurallar: RULES, islem: trades, acik: [...pos.values()].reduce((a, m) => a + m.size, 0), bekleyen: [...wait.values()].reduce((a, m) => a + m.size, 0),
      islemYapan: traded.length, artida: traded.filter(([, s]) => s.net > 0).length, aday: ph('ADAY').length, terfi: ph('TERFI').length, soz: ph('SOZ').length, dustu: ph('DUSTU').length,
      secilenlerSonra: { kurgu: sel.length, n: oosN, netUsd: r4(oosNet), not: 'terfi edenlerin terfiden SONRAKİ toplamı: eksideyse seçim şanstı' },
      boyutlar: { sinyal: dim('sinyal', k => k.sig + '_' + k.sigSide[0]), yon: dim('yon', k => k.yon), stop: dim('stop', k => k.stop), hedef: dim('hedef', k => 'H' + k.hedef), sure: dim('sure', k => k.sure / 1000 + 's'), giris: dim('giris', k => k.giris) },
      sozler: ph('SOZ').map(([id, s]) => row(id, s)).sort((a, b) => b.sonraNetUsd - a.sonraNetUsd).slice(0, limit),
      terfiler: ph('TERFI').map(([id, s]) => row(id, s)).sort((a, b) => b.sonraNetUsd - a.sonraNetUsd).slice(0, limit),
      enIyi: traded.map(([id, s]) => row(id, s)).sort((a, b) => b.netUsd - a.netUsd).slice(0, limit), enKotu: traded.map(([id, s]) => row(id, s)).sort((a, b) => a.netUsd - b.netUsd).slice(0, 5) }; }
  function karne(limit = 8) { const s = status(limit); return { note: 'army of ' + s.kurgu + ' rule variants measured forward; SOZ = profitable both before AND after promotion (after-fee USD per 400 USD trade)',
    soz: s.sozler.map(r => ({ id: r.id, afterN: r.sonraN, afterNetUsd: r.sonraNetUsd })), promotedAfterTotal: s.secilenlerSonra }; }
  function jevKendisi() { return JEV_KURGU.map(k => row(k.id, st.get(k.id))); }
  return { tick, onPrint, status, karne, isSoz, save, menu, openNow, jevKendisi, hrCycle, ligCycle, ligStatus, isSeated: id => seats.some(x => x.id === id), inListe: (id, now = clock()) => listeIds(now).has(id),
    _test: { st, pos, wait, record, fired, KB, retired, hires, hrLog, addHire, retire, seats, ligLog, listeIds, adaylar } };
}
const KURGU_BY = Object.fromEntries(KURGU.map(k => [k.id, k]));
module.exports = { createOrdu, KURGU, JEV_KURGU, RULES, HR, LIG, ORDU_VERSION, SIGNALS };
