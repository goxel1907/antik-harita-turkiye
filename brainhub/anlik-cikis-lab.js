'use strict';
// R2544.215 ÇIKIŞ LAB (kullanıcı 01.12 16:3x, CANLI 51 işlem −11,17 $ sonrası: "bu duruma bir algoritma ekle; zamanlama kâr odaklı; çıkış, kâr takibi").
// Neden: 01.12 CANLI'da sanal Bulgu ücretten önce +0,26 $/işlem (150 $ lot), gerçek −0,09 $. Sanal model iyimser: hedefi TAM fiyatından dolmuş sayar,
// gecikmeyi saymaz ve son işlem fiyatıyla tetikler; Binance'teki stop/hedef ise İŞARET FİYATIYLA (MARK_PRICE) tetiklenir.
// Bu laboratuvar Bulgu çalışanının HER sinyalinde aynı girişi 7 çıkış kuralıyla GERÇEKÇİ yürütür ve AYNI işlemler üzerinde karşılaştırır
// (eşli fark, t değeri, iki yarı, en iyi hariç). Geçmiş veri yok, ileriye dönük. Hiçbiri gerçek emre bağlı değil; karar ölçümden sonra kullanıcının.
// GERÇEKÇİ YÜRÜTME (01.12 gerçek 51 işlemden ayarlandı; baştan sabit):
//   giriş: sinyalden 400 ms sonra o anki karşı fiyattan (AL = satış fiyatı, SAT = alış fiyatı)
//   borsadaki stop / hedef: işaret fiyatıyla tetiklenir (SABIT_SON hariç), tetikten 150 ms sonra karşı fiyattan dolar (hedef tam fiyatından değil)
//   stop taşıma (başa baş, iz süren): emir değiştirme 700 ms sonra etkin olur
//   yerel çıkış (süre, erken kesme): 1000 ms sonra karşı fiyattan (gerçekte süre çıkışı ortalama 61,5 sn)
//   ücret: giriş ve çıkış taker %0,05; işlem 400 $ (ofisle aynı), Office yürütücünün lot büyüklüğünde gösterir
const fs = require('fs'), path = require('path');
const LAB_VERSION = 'R2544.215-CIKIS-LAB';
const EXEC = { inMs: 400, exMs: 150, moveMs: 700, localMs: 1000, fee: 0.0005, notional: 400 };
// ÇIKIŞ KURALLARI (R = stop mesafesi). Eşikler baştan sabit.
const RULES = {
  SABIT: { ad: 'Bugünkü kural: stop 1R, hedef 2R, 60 sn (Binance gibi işaret fiyatıyla tetik)', target: 2, holdMs: 60e3, trig: 'MARK' },
  SABIT_SON: { ad: 'Bugünkü kural, tetik SON İŞLEM fiyatıyla (Binance ayarı CONTRACT_PRICE olsaydı)', target: 2, holdMs: 60e3, trig: 'LAST' },
  BASABAS: { ad: '1R kârda stop girişe (+%0,1 ücret payı) taşınır', target: 2, be: { atR: 1, lvl: 0.001 }, holdMs: 60e3, trig: 'MARK' },
  HIZLI_KAR: { ad: 'Hedef 1R; 0,5R kârda stop girişe (+%0,1) taşınır', target: 1, be: { atR: 0.5, lvl: 0.001 }, holdMs: 60e3, trig: 'MARK' },
  ERKEN_KES: { ad: '15 sn içinde 0,25R kâr görmezse çıkar (yoksa bugünkü kural)', target: 2, early: { ms: 15e3, minR: 0.25 }, holdMs: 60e3, trig: 'MARK' },
  IZ_SURE: { ad: 'Hedef yok; 0,5R kârdan sonra stop en iyi fiyatın 0,5R gerisinden izler; 60 sn\'de kârda değilse çıkar; en çok 5 dk', target: null, trail: { startR: 0.5, gapR: 0.5 }, holdMs: 60e3, at60: 'KARDA_KAL', maxMs: 300e3, trig: 'MARK' },
  KAR_ZAMAN: { ad: '60 sn\'de 0,3R ve üstü kârdaysa çıkmaz: hedef kalkar, 0,5R iz süren stopla en çok 5 dk tutar', target: 2, holdMs: 60e3, at60: 'UZAT', extend: { minR: 0.3, gapR: 0.5 }, maxMs: 300e3, trig: 'MARK' } };
const ORDER = Object.keys(RULES);
// Kanıt (baştan sabit): en az 200 eşli işlem; SABIT'e göre fark t ≥ 2; iki yarıda fark > 0; en iyi işlem hariç fark > 0.
const KANIT = { minN: 200, minT: 2, keep: 5000 };
const r4 = v => Number.isFinite(v) ? Number(v.toFixed(4)) : null;
const sum = a => a.reduce((p, q) => p + q, 0);

function createCikisLab({ market, clock = () => Date.now(), dataDir = null, journal = () => {} } = {}) {
  const file = dataDir ? path.join(dataDir, 'anlik', 'cikis-lab.json') : null;
  const pending = [], open = [], sigs = new Map(), marks = new Map(), proxyAt = new Map();
  let done = [], sid = 0, startedAt = null, dropped = 0, markSeen = 0, proxyN = 0;
  const agg = Object.fromEntries(ORDER.map(k => [k, { why: {}, msSum: 0, n: 0 }]));
  if (file) try { const j = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (Array.isArray(j?.done)) done = j.done.filter(d => d && d.r && typeof d.r === 'object').slice(-KANIT.keep);
    if (Number.isFinite(j?.sid)) sid = j.sid; if (Number.isFinite(j?.startedAt)) startedAt = j.startedAt; if (Number.isFinite(j?.dropped)) dropped = j.dropped;
    for (const k of ORDER) if (j?.agg?.[k]) agg[k] = { why: { ...(j.agg[k].why || {}) }, msSum: Number(j.agg[k].msSum) || 0, n: Number(j.agg[k].n) || 0 }; } catch {}
  const fav = (pos, px) => pos.side === 'LONG' ? (px - pos.entry) / pos.entry : (pos.entry - px) / pos.entry;
  const exitSidePx = (pos, x) => pos.side === 'LONG' ? x.bid : x.ask;
  const okBook = x => !!(x && x.bid > 0 && x.ask > 0);

  function onSignal({ sym, side, d, at, kid = null } = {}) {
    if (!sym || !(d > 0) || !['LONG', 'SHORT'].includes(side)) return null; at = Number.isFinite(at) ? at : clock();
    const id = ++sid; if (startedAt === null) startedAt = at;
    sigs.set(id, { id, at, sym, side, kid, res: {}, left: ORDER.length });
    for (const rule of ORDER) pending.push({ id, rule, sym, side, d, due: at + EXEC.inMs });
    return id; }
  function finish(pos, net, why, now) { const s = sigs.get(pos.id); if (!s) return;
    s.res[pos.rule] = net === null ? null : r4(net); s.left--;
    if (net !== null) { const a = agg[pos.rule]; a.n++; a.msSum += now - pos.at; a.why[why] = (a.why[why] || 0) + 1; }
    if (s.left <= 0) { sigs.delete(pos.id); done.push({ at: s.at, sym: s.sym, side: s.side, r: Object.fromEntries(ORDER.map(k => [k, s.res[k] ?? null])) }); if (done.length > KANIT.keep) done.splice(0, done.length - KANIT.keep); } }
  function schedule(pos, why, delay, now) { if (pos.exitDue) return; pos.exitDue = now + delay; pos.exitWhy = why; }
  function applyMove(pos, now) { if (pos.nextStop && now >= pos.nextStop.at) { pos.stopLvl = Math.max(pos.stopLvl, pos.nextStop.lvl); pos.nextStop = null; } }
  // borsadaki stop/hedef: kuralın tetik türü (işaret fiyatı ya da son işlem) gelince
  function trigger(pos, px, now, kind) { if (pos.exitDue || RULES[pos.rule].trig !== kind || !(px > 0)) return; applyMove(pos, now);
    const f = fav(pos, px);
    if (f <= pos.stopLvl) return schedule(pos, pos.stopLvl > -pos.d + 1e-12 ? (pos.stopLvl >= 0 ? 'KAR_STOPU' : 'IZ_STOP') : 'STOP', EXEC.exMs, now);
    if (pos.target !== null && f >= pos.target) return schedule(pos, 'HEDEF', EXEC.exMs, now); }
  // yürütücünün yerel gözlemi (son işlemler): en iyi kâr, başa baş / iz süren stop taşıma isteği (700 ms sonra etkin)
  function observe(pos, p, now) { if (pos.exitDue) return; const R = RULES[pos.rule], f = fav(pos, p); if (f > pos.best) pos.best = f;
    let want = null; if (R.be && pos.best >= R.be.atR * pos.d) want = R.be.lvl;
    const gapR = pos.extended ? R.extend.gapR : (R.trail && pos.best >= R.trail.startR * pos.d ? R.trail.gapR : null);
    if (gapR !== null) { const lvl = pos.best - gapR * pos.d; want = want === null ? lvl : Math.max(want, lvl); }
    if (want === null || want <= pos.stopLvl + 1e-12) return;
    if (pos.nextStop) pos.nextStop.lvl = Math.max(pos.nextStop.lvl, want); else pos.nextStop = { lvl: want, at: now + EXEC.moveMs }; }
  function onPrint(sym, p, now = clock()) { if (!(p > 0)) return; for (const pos of open) if (pos.sym === sym) { observe(pos, p, now); trigger(pos, p, now, 'LAST'); } }
  function onMark(sym, m, now = clock()) { if (!(m > 0)) return; markSeen++; marks.set(sym, { m, at: now }); for (const pos of open) if (pos.sym === sym) trigger(pos, m, now, 'MARK'); }

  function tick(now = clock()) {
    for (let i = pending.length - 1; i >= 0; i--) { const e = pending[i]; if (now < e.due) continue; pending.splice(i, 1); const x = market.get(e.sym);
      if (!okBook(x)) { dropped++; finish({ id: e.id, rule: e.rule, at: now }, null, 'VERI_YOK', now); continue; }
      const R = RULES[e.rule];
      open.push({ id: e.id, rule: e.rule, sym: e.sym, side: e.side, d: e.d, entry: e.side === 'LONG' ? x.ask : x.bid, at: now, best: 0, stopLvl: -e.d,
        target: R.target ? R.target * e.d : null, nextStop: null, extended: false, h60: false, exitDue: null, exitWhy: null }); }
    for (let i = open.length - 1; i >= 0; i--) { const pos = open[i], R = RULES[pos.rule], x = market.get(pos.sym);
      if (pos.exitDue) { if (now >= pos.exitDue) { open.splice(i, 1);
          if (!okBook(x)) { dropped++; finish(pos, null, 'VERI_YOK', now); continue; }
          finish(pos, EXEC.notional * fav(pos, exitSidePx(pos, x)) - 2 * EXEC.fee * EXEC.notional, pos.exitWhy, now); }
        continue; }
      applyMove(pos, now);
      const el = now - pos.at, fNow = okBook(x) ? fav(pos, exitSidePx(pos, x)) : null;
      if (R.early && el >= R.early.ms && pos.best < R.early.minR * pos.d) { schedule(pos, 'ERKEN', EXEC.localMs, now); continue; }
      if (el >= (R.maxMs || R.holdMs)) { schedule(pos, 'SURE', EXEC.localMs, now); continue; }
      if (el >= R.holdMs && !pos.h60) { pos.h60 = true;
        if (R.at60 === 'UZAT') { if (fNow !== null && fNow >= R.extend.minR * pos.d) { pos.extended = true; pos.target = null; const lvl = pos.best - R.extend.gapR * pos.d; if (lvl > pos.stopLvl) pos.nextStop = { lvl, at: now + EXEC.moveMs }; }
          else schedule(pos, 'SURE', EXEC.localMs, now); }
        else if (R.at60 === 'KARDA_KAL') { if (!(fNow > 0)) schedule(pos, 'SURE', EXEC.localMs, now); }
        else schedule(pos, 'SURE', EXEC.localMs, now); } }
    // işaret fiyatı akışı gelmiyorsa (3 sn) saniyede bir orta fiyat yaklaşık işaret sayılır; sayısı durumda yazılır
    for (const sym of new Set(open.filter(p => !p.exitDue && RULES[p.rule].trig === 'MARK').map(p => p.sym))) { const lm = marks.get(sym); if (lm && now - lm.at <= 3000) continue;
      if (now - (proxyAt.get(sym) || 0) < 1000) continue; proxyAt.set(sym, now); const x = market.get(sym); if (!okBook(x)) continue; proxyN++;
      const mid = (x.bid + x.ask) / 2; for (const pos of open) if (pos.sym === sym) trigger(pos, mid, now, 'MARK'); } }

  // eşli karşılaştırma: aynı sinyalde kural − SABIT
  function stats(xs) { const n = xs.length, s = sum(xs), h = Math.floor(n / 2), best = n ? Math.max(...xs) : 0, mean = n ? s / n : null;
    const sd = n > 1 ? Math.sqrt(sum(xs.map(v => (v - mean) ** 2)) / (n - 1)) : null;
    return { n, sum: s, mean, t: sd > 0 ? mean / (sd / Math.sqrt(n)) : null, h1: sum(xs.slice(0, h)), h2: sum(xs.slice(h)), exBest: s - Math.max(0, best), win: xs.filter(v => v > 0).length }; }
  function karne(lotUsd = 150) { const sc = (Number(lotUsd) > 0 ? Number(lotUsd) : 150) / EXEC.notional, u = v => r4(v === null ? null : v * sc);
    return ORDER.map(k => { const own = stats(done.filter(d => d.r[k] !== null && d.r[k] !== undefined).map(d => d.r[k])), a = agg[k];
      const pr = k === 'SABIT' ? null : stats(done.filter(d => d.r[k] != null && d.r.SABIT != null).map(d => d.r[k] - d.r.SABIT));
      return { kural: k, ad: RULES[k].ad, n: own.n, islemBasiUsd: u(own.mean), toplamUsd: u(own.sum), kazananPct: own.n ? Math.round(100 * own.win / own.n) : null, ortSureSn: a.n ? r4(a.msSum / a.n / 1000) : null, cikislar: a.why,
        kendi: { ilkYariUsd: u(own.h1), ikinciYariUsd: u(own.h2), enIyiHaricUsd: u(own.exBest), artida: own.n >= KANIT.minN && own.sum > 0 && own.exBest > 0 && own.h1 > 0 && own.h2 > 0 },
        fark: pr && { n: pr.n, islemBasiUsd: u(pr.mean), t: r4(pr.t), ilkYariUsd: u(pr.h1), ikinciYariUsd: u(pr.h2), enIyiHaricUsd: u(pr.exBest),
          gecti: pr.n >= KANIT.minN && pr.t !== null && pr.t >= KANIT.minT && pr.h1 > 0 && pr.h2 > 0 && pr.exBest > 0 } }; }); }
  function status(lotUsd = 150, now = clock()) { return { version: LAB_VERSION, yurutme: EXEC, kanit: KANIT, lotUsd, baslangic: startedAt ? new Date(startedAt).toISOString() : null,
    sinyal: sid, tamamlanan: done.length, acik: open.length, bekleyen: pending.length, veriYok: dropped, isaret: { akis: markSeen, yaklasik: proxyN }, kurallar: karne(lotUsd) }; }
  function save(now = clock()) { if (!file) return; try { fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file + '.tmp', JSON.stringify({ version: LAB_VERSION, savedAt: new Date(now).toISOString(), startedAt, sid, dropped, agg, done }));
    fs.renameSync(file + '.tmp', file); } catch {} }
  return { onSignal, onPrint, onMark, tick, karne, status, save, _test: { pending, open, sigs, done: () => done, agg, stats } };
}
module.exports = { createCikisLab, LAB_VERSION, EXEC, RULES, ORDER, KANIT };
