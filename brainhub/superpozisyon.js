'use strict';
// R2544.365 SÜPERPOZİSYON (kullanıcı 23.12: "sonsuz olasılıklar dünyasında kendini bile şaşırt").
// Askerler yönü bilemiyor; bu birlik yönü hiç tahmin etmez. Aynı coinde 4 dalga aşağıda LONG, 4 dalga yukarıda SHORT emri AYNI ANDA bekler.
// Fiyat hangisine çarparsa o gerçek olur, öbürü o anda silinir. Fiyatın peşinden gidilmez; emir yalnız-bekleyendir (GTX), ucuz ücret öder.
//  • 10 sn'de bir yeni fiyata taşınır: yavaş kayma değil yalnız ani sıçrama yakalanır.
//  • Ordu işlem açacaksa çift önce çekilir: birlik ordunun önünü kesmez. Aynı anda tek açık işlem kuralı bozulmaz.
//  • Bilgisayar ya da bağlantı ölürse Binance 30 sn içinde emirleri kendisi siler (ölü adam sayacı). Sayaç kurulamazsa emir dizilmez.
// Bu dosya yalnız sırayı ve durumu yönetir; borsaya giden her adım `io` ile dışarıdan verilir. Bütün adımlar tek sırada yürür (kilit).
const SUPER = Object.freeze({ surum: 'R2544.365', kat: 4, yenileMs: 10000, enAzDalgaBps: 10, enCokStopPct: 0.012, enAzStopDalga: 2, stopTasiyiciPay: 1, hedefPay: 0.5, sureMs: 120000,
  olumMs: 30000, tutDalga: 0.35, tutOran: 0.2, yoklaMs: 2000, kontrolMs: 150, hataBekleMs: 60000, degisOran: 1.25, isinmaSn: 60 });
// Fiyat ve dalgadan çiftin planı. Uygun değilse { neden }.
function planla({ px, dalga, minStopPct = 0.0055, kat = SUPER.kat } = {}) { // kat: emrin kaç dalga uzakta bekleyeceği (R2544.367 YAZGI 1 dalga); stop ve hedef değişmez
  const s = typeof dalga === 'number' && Number.isFinite(dalga) ? dalga : null;
  if (!(typeof px === 'number' && px > 0) || !(s > 0)) return { neden: 'VERI_YOK' };
  if (s * 1e4 < SUPER.enAzDalgaBps) return { neden: 'DALGA_KUCUK' };
  if (s * SUPER.enAzStopDalga > SUPER.enCokStopPct + 1e-12) return { neden: 'DALGA_BUYUK' }; // stop 2 dalgadan yakın kalırdı: gürültüde kesilir
  // En oynak Top 3 coini dışarıda kalmaz: emir yine 4 dalga uzakta bekler, stop en çok %1,2 (50 $ × 10x'te ~6 $).
  const uzak = kat * s, tam = SUPER.kat * s, stopPct = Math.min(SUPER.enCokStopPct, Math.max(minStopPct, tam * SUPER.stopTasiyiciPay));
  return { ref: px, dalga: s, uzak, LONG: px * (1 - uzak), SHORT: px * (1 + uzak), stopPct, hedefPct: tam * SUPER.hedefPay };
}
function createSuperpozisyon({ clock = () => Date.now(), io } = {}) {
  let faz = 'BOS', cift = null, neden = null, bekle = 0, sonPx = null, sonTemas = -Infinity, sonYokla = 0, bekleyen = 0, zincir = Promise.resolve();
  const say = { dizildi: 0, tasindi: 0, coktu: 0, orduyaYol: 0, ciftDolum: 0, hata: 0, belirsiz: 0 };
  const sirala = f => { bekleyen++; const r = zincir.then(f).finally(() => { bekleyen--; }); zincir = r.catch(e => { say.hata++; neden = 'HATA: ' + String(e?.message || e).slice(0, 80); }); return r; };
  const yonler = () => cift ? ['LONG', 'SHORT'].filter(y => cift.emir[y]) : [];
  const doldu = r => !!r && Number(r.executedQty) > 0, bitti = r => !!r && ['FILLED', 'CANCELED', 'EXPIRED', 'EXPIRED_IN_MATCH', 'REJECTED'].includes(r.status);
  // Sayaç kapatılmadan bırakılırsa 30 sn sonra o coinin emirlerini siler; açık işlemin emrine dokunmaması için ısrarla kapatılır.
  async function sayacKapat(sym) { for (let i = 0; i < 5; i++) { if (await io.sayac(sym, 0).catch(() => false)) return true; await io.uyu?.(300); } say.hata++; return false; }
  async function cokert(yon, satir) {
    faz = 'COKUYOR'; say.coktu++; const c = cift, p = c.emir[yon], oteki = yon === 'LONG' ? 'SHORT' : 'LONG', q = c.emir[oteki]; let yan = null; io.basla(p);
    try {
      // Stop öncelikli: öbür emrin silinmesi ve sayaç aynı anda gider, stop onları beklemez.
      yan = Promise.all([q ? io.iptal(q).then(r => { if (!r) { say.belirsiz++; io.kurtar(q); } else if (doldu(r)) { say.ciftDolum++; io.ciftDolum(q, r, p); } else io.birak([q]); }) : null, sayacKapat(c.sym)]);
      if (!bitti(satir)) { await io.uyu?.(200); satir = await io.sorgu(p) || satir; } // kısmi dolum: kalanına kısacık süre
      const son = bitti(satir) ? satir : await io.iptal(p);
      const sonuc = son ? await io.coktu(p, son) : (say.belirsiz++, io.kurtar(p), null); neden = sonuc?.ok ? null : 'DOLUM_KURTARMADA'; return { coktu: true, sonuc };
    } finally { try { await yan; } catch { say.hata++; } cift = null; faz = 'BOS'; for (const x of Object.values(c.emir)) io.bitir(x); }
  }
  async function topla(n) {
    if (faz !== 'BEKLIYOR' || !cift) return { coktu: false }; const c = cift, y = yonler();
    const sk = sayacKapat(c.sym), r = await Promise.all(y.map(x => io.iptal(c.emir[x]))); // dolum çıkarsa stop sayacı beklemez
    const i = r.findIndex(doldu); if (i >= 0) { const o = r.findIndex((x, k) => k > i && doldu(x)); const kalan = y.filter((_, k) => k !== i); // silinirken doldu: kazanan işlem olur
      for (const k of kalan) { const rr = r[y.indexOf(k)]; if (!rr) { say.belirsiz++; io.kurtar(c.emir[k]); } else if (o >= 0 && y[o] === k) { say.ciftDolum++; io.ciftDolum(c.emir[k], rr, c.emir[y[i]]); } else io.birak([c.emir[k]]); delete c.emir[k]; }
      return cokert(y[i], r[i]); }
    const temiz = y.filter((_, k) => r[k]).map(x => c.emir[x]), kir = y.filter((_, k) => !r[k]).map(x => c.emir[x]);
    if (temiz.length) io.birak(temiz); for (const p of kir) { say.belirsiz++; io.kurtar(p); }
    await sk; cift = null; faz = 'BOS'; neden = n; return { coktu: false, belirsiz: kir.length > 0 };
  }
  async function diz(a) {
    faz = 'DIZILIYOR'; sonPx = null; let h = null;
    try {
      h = await io.hazirla(a); if (!h?.emir) { neden = h?.neden || 'HAZIRLANAMADI'; if (h?.bekle) bekle = clock() + SUPER.hataBekleMs; return; }
      const engel = io.engel(); if (engel) { io.birak(Object.values(h.emir)); neden = engel; return; }
      if (!await io.sayac(a.sym, SUPER.olumMs).catch(() => false)) { io.birak(Object.values(h.emir)); neden = 'OLU_ADAM_SAYACI_KURULAMADI'; bekle = clock() + SUPER.hataBekleMs; return; }
      cift = { sym: a.sym, oncelik: a.oncelik || 0, ...h.plan, emir: { ...h.emir }, at: clock(), sayacAt: clock() }; const y = yonler(), r = await Promise.all(y.map(x => io.gonder(cift.emir[x])));
      faz = 'BEKLIYOR'; sonYokla = clock(); neden = null; say.dizildi++;
      const red = r.findIndex(x => x?.red); if (red >= 0) { const n = r[red].neden || 'EMIR_REDDEDILDI'; for (let i = 0; i < y.length; i++) if (r[i]?.red) { io.birak([cift.emir[y[i]]]); delete cift.emir[y[i]]; } await topla(n); if (!r[red].hemen) bekle = clock() + SUPER.hataBekleMs; return; }
    } finally { if (faz === 'DIZILIYOR') { faz = 'BOS'; cift = null; } }
    if (sonPx !== null) await kontrol(); // emirler yoldayken fiyat çarptıysa hemen sorulur
  }
  const gecti = px => !!cift && ((cift.emir.LONG && px <= cift.LONG) || (cift.emir.SHORT && px >= cift.SHORT));
  async function kontrol() {
    if (faz !== 'BEKLIYOR' || !cift) return null; sonYokla = clock(); const y = yonler(), r = await Promise.all(y.map(x => io.sorgu(cift.emir[x])));
    const i = r.findIndex(doldu); if (i >= 0) return cokert(y[i], r[i]);
    if (r.some(bitti)) return topla('EMIR_BORSADA_KAPANMIS'); return null;
  }
  async function tur() {
    const now = clock(), engel = io.engel();
    if (faz === 'BEKLIYOR') {
      if (engel) return topla(engel); if (now - sonYokla >= SUPER.yoklaMs) { const k = await kontrol(); if (k || faz !== 'BEKLIYOR') return k; }
      if (now - cift.at < SUPER.yenileMs) return null;
      const L = io.adaylar(), b = L.find(x => x.sym === cift.sym), en = L[0];
      const onc = x => x?.oncelik || 0, dahaIyi = b && en.sym !== b.sym && (onc(en) > onc(b) || (onc(en) === onc(b) && !onc(b) && en.dalga > b.dalga * SUPER.degisOran)); // R2544.367: yazılı olay öne geçer
      if (b && !dahaIyi && onc(b) === (cift.oncelik || 0) && Math.abs(b.px / cift.ref - 1) < SUPER.tutDalga * cift.dalga && Math.abs(b.dalga / cift.dalga - 1) < SUPER.tutOran && yonler().every(x => b.yon.includes(x)) && b.yon.length === yonler().length) {
        if (await io.sayac(cift.sym, SUPER.olumMs).catch(() => false)) { cift.at = clock(); return null; } return topla('OLU_ADAM_SAYACI_KURULAMADI'); }
      const t = await topla('TASINIYOR'); if (t.coktu || t.belirsiz) return t; say.tasindi++; if (io.engel()) return t; const a = io.adaylar()[0]; return a ? diz(a) : null;
    }
    if (faz !== 'BOS') return null; if (engel) { neden = engel; return null; } if (now < bekle) return null;
    const a = io.adaylar()[0]; if (!a) { neden = 'UYGUN_COIN_YOK'; return null; } return diz(a);
  }
  return {
    tik: () => bekleyen ? null : sirala(tur),
    // Her gerçek işlem buraya gelir; çarpma görülünce emir hemen sorulur.
    islem(sym, px) { if (!cift && faz !== 'DIZILIYOR') return null; if (cift && cift.sym !== sym) return null; if (cift && gecti(px)) sonPx = px; if (faz !== 'BEKLIYOR' || !gecti(px)) return null; const n = clock(); if (n - sonTemas < SUPER.kontrolMs) return null; sonTemas = n; return sirala(kontrol); },
    aktif: () => faz !== 'BOS' || bekleyen > 0,
    cek: n => { if (faz === 'BOS' && !bekleyen) return null; if (n === 'ORDUYA_YOL') say.orduyaYol++; return sirala(() => topla(n)).catch(() => ({ coktu: false, belirsiz: true })); },
    durum: () => ({ surum: SUPER.surum, faz, neden, ...say, cift: cift ? { sym: cift.sym, ref: cift.ref, dalgaBps: Math.round(cift.dalga * 1e5) / 10, LONG: cift.emir.LONG ? cift.LONG : null, SHORT: cift.emir.SHORT ? cift.SHORT : null, stopPct: cift.stopPct, hedefPct: cift.hedefPct, at: cift.at } : null })
  };
}
module.exports = { SUPER, planla, createSuperpozisyon };
