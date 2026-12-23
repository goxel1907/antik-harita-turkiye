'use strict';
// R2544.364 HAYALET BİRLİĞİ (kullanıcı 23.12: "ölç demedim, entegre et dedim").
// Öbür askerler fiyat oynayınca koşar; hayaletler fiyat gelmeden yerini alır. Coinin o anki titreşimi (10 sn'lik oynaklık = 1 dalga) her işlemle ölçülür,
// 10 saniyede bir 2/3/4/6 dalga uzağa hayalet dizilir. Gerçek işlem hayaleti geçince TEMAS başlar:
//  • GERİ: fiyat uçtan yarım dalga döner ve son 1,5 sn'nin parası dönüş yönüne geçerse SALDIRI çıkar, karar turu beklenmeden uyanır.
//  • KIRILMA: fiyat hayaleti bir dalga daha aşar ve para arkasındaysa yalnız oy verir; tetik çekmez (uçtan kovalama yok).
// Son karar yine bütün ordunundur. Emir göndermez, ağ istemez. LONG/SHORT aynadır. Akış koparsa ya da işlem eskiyse susar.
const HAYALET = Object.freeze({ surum: 'R2544.364', dalgaMs: 10000, emirMs: 250, uzak: [2, 3, 4, 6], isinmaSn: 60, enAzBps: 10, akisMs: 1500, enAzIslem: 5, akis: 0.60, donusDalga: 0.5, donusBps: 6, temasMs: 8000, sinyalMs: 10000, bayatMs: 4000, kopukSn: 20, uyanMs: 400, enCokCoin: 16 });
const KIRILAN = HAYALET.uzak.filter((k, i, a) => !(a[i + 1] - k <= 1)); // sonraki hayalet bir dalga ötedeyse kırılma ona çarpma demektir; ayrı asker boş kalırdı
const HAYALET_TR = Object.freeze(Object.fromEntries([...HAYALET.uzak.map(k => ['GERI' + k, `Hayalet: ${k} dalgadan geri tepme`]), ...KIRILAN.map(k => ['KIR' + k, `Hayalet: ${k} dalga kırılması`])]));
function createHayalet({ clock = () => Date.now(), uyandir = null } = {}) {
  const alan = new Map(); let sira = 0; const sayac = { dalga: 0, temas: 0, geri: 0, kirilma: 0, bayat: 0 };
  const yeni = () => ({ sn: 0, px: null, vary: null, nSn: 0, ag: null, temas: null, akis: [], sinyal: null, at: 0 });
  const pay = (c, yon) => { let a = 0, t = 0; for (const x of c.akis) { t += x[2]; if (x[1] === yon) a += x[2]; } return c.akis.length >= HAYALET.enAzIslem && t > 0 ? a / t : null; };
  // px: işlem fiyatı, T: borsa işlem saati, isaret: +1 alıcı / -1 satıcı, quote: dolar
  function tik(sym, px, T, isaret, quote) {
    if (!sym || !(px > 0) || !(T > 0)) return null; const now = clock();
    let c = alan.get(sym); if (!c) { alan.set(sym, c = yeni()); if (alan.size > HAYALET.enCokCoin) alan.delete(alan.keys().next().value); }
    const sn = Math.floor(T / 1000); if (sn < c.sn) return null; // geç gelen eski işlem sayılmaz
    if (c.sn && sn - c.sn > HAYALET.kopukSn) { alan.set(sym, c = yeni()); }
    if (now - T > HAYALET.bayatMs) { c.temas = null; c.ag = null; sayac.bayat++; } c.at = now;
    if (sn > c.sn) { if (c.px) { const g = sn - c.sn, r = Math.log(px / c.px) ** 2 / g; for (let i = 0; i < g; i++) c.vary = c.vary === null ? r : c.vary * 0.9885 + r * 0.0115; c.nSn += g; } c.px = px; c.sn = sn; }
    c.son = px; if (quote > 0 && (isaret === 1 || isaret === -1)) c.akis.push([T, isaret, quote]); while (c.akis.length && c.akis[0][0] < T - HAYALET.akisMs) c.akis.shift();
    if (now - T > HAYALET.bayatMs) return null;
    if (c.temas) return temasta(c, sym, px, T, now);
    const g = c.ag;
    if (g && T >= g.bas) { const u = (px - g.ref) / (g.ref * g.s); if (Math.abs(u) > HAYALET.uzak[0]) { sayac.temas++; c.ag = null; c.temas = { kir: u > 0 ? 1 : -1, ref: g.ref, s: g.s, k: HAYALET.uzak[0], uc: px, T0: T, at: now, durum: 'TEMAS' }; return temasta(c, sym, px, T, now); } }
    if (c.nSn >= HAYALET.isinmaSn && (!g || T >= g.bit)) { const s = Math.sqrt(c.vary * HAYALET.dalgaMs / 1000); c.ag = HAYALET.uzak[0] * s * 1e4 >= HAYALET.enAzBps ? { ref: px, s, bas: T + HAYALET.emirMs, bit: T + HAYALET.emirMs + HAYALET.dalgaMs } : null; if (c.ag) sayac.dalga++; }
    return null;
  }
  function temasta(c, sym, px, T, now) {
    const t = c.temas; if (T - t.T0 > HAYALET.temasMs) { c.temas = null; return null; } if (t.durum === 'DONDU') return null;
    if (t.kir * (px - t.uc) > 0) t.uc = px; const birim = t.ref * t.s, uz = t.kir * (t.uc - t.ref) / birim; for (const k of HAYALET.uzak) if (uz > k && k > t.k) { t.k = k; t.durum = 'TEMAS'; }
    const geri = t.kir * (t.uc - px), lehte = pay(c, -t.kir);
    if (lehte !== null && geri >= Math.max(HAYALET.donusDalga * birim, t.ref * HAYALET.donusBps / 1e4) && lehte >= HAYALET.akis) {
      t.durum = 'DONDU'; sayac.geri++; c.sinyal = { id: ++sira, sym, asker: 'GERI' + t.k, dalga: t.k, side: t.kir > 0 ? 'SHORT' : 'LONG', at: now, px, ucPct: Math.round(t.kir * (t.uc / t.ref - 1) * 1e4) / 100, geriPct: Math.round(geri / t.uc * 1e4) / 100 };
      if (typeof uyandir === 'function') try { uyandir(sym); } catch {} return c.sinyal;
    }
    const arka = pay(c, t.kir); if (t.durum === 'TEMAS' && KIRILAN.includes(t.k) && arka !== null && arka >= HAYALET.akis && uz >= t.k + 1 - 1e-9 && geri < HAYALET.donusDalga * birim) { t.durum = 'KIRILDI'; sayac.kirilma++; }
    return null;
  }
  // Yalnız en uzaktaki hayalet konuşur: iç içe hayaletler aynı hareketi dört kez saydırmaz.
  function oku(sym) {
    const c = alan.get(sym), now = clock(); if (!c || now < c.at || now - c.at > HAYALET.sinyalMs) return null;
    const s = c.sinyal && now - c.sinyal.at <= HAYALET.sinyalMs ? { ...c.sinyal } : null, t = c.temas && now - c.temas.at <= HAYALET.temasMs ? c.temas : null, oy = {};
    if (s) oy[s.asker] = s.side; else if (t) oy[(t.durum === 'KIRILDI' ? 'KIR' : 'GERI') + t.k] = (t.durum === 'KIRILDI' ? t.kir : -t.kir) > 0 ? 'LONG' : 'SHORT';
    return s || t ? { at: c.at, sinyal: s, oy } : null;
  }
  // R2544.365: süperpozisyon aynı dalgayı kullanır (ikinci bir ölçüm yok).
  const dalga = sym => { const c = alan.get(sym), now = clock(); return c && c.vary !== null && c.nSn >= HAYALET.isinmaSn && now >= c.at && now - c.at <= HAYALET.bayatMs ? { dalga: Math.sqrt(c.vary * HAYALET.dalgaMs / 1000), px: c.son, at: c.at } : null; };
  const durum = () => { const now = clock(); return { surum: HAYALET.surum, ...sayac, coin: [...alan].filter(([, c]) => now - c.at < 15000).map(([sym, c]) => ({ sym, dalgaBps: c.vary === null ? null : Math.round(Math.sqrt(c.vary * HAYALET.dalgaMs / 1000) * 1e5) / 10, faz: c.sinyal && now - c.sinyal.at <= HAYALET.sinyalMs ? 'SALDIRI' : c.temas ? c.temas.durum : c.ag ? 'PUSUDA' : 'ISINIYOR', side: c.sinyal && now - c.sinyal.at <= HAYALET.sinyalMs ? c.sinyal.side : null })) }; };
  return { tik, oku, dalga, durum, sil: () => alan.clear() };
}
module.exports = { HAYALET, HAYALET_TR, createHayalet };
