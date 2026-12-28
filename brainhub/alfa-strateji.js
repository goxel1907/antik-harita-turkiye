'use strict';
// R2544.385 ALFA STRATEJİ (kullanıcı 29.12.2026: "canlı işlem alınmış videolara bak, bu stratejileri birebir ekle, alfa strateji olarak açık gelsin;
// videodaki grafik durumları da önemli; panelde strateji ve mum grafik anlatımı sihirli Fibo gibi olsun; test iyi giderse tek tuşla canlıya geçsin").
// Kaynak: Alfa Trade Club'ın 45 videoluk canlı işlem listesi (40 anlatım + açılabilen ekran görüntüleri). Kural ölçümden ÖNCE sabitlendi, sonuca bakıp değiştirilmedi.
//  A  Hız, yavaşlama, sahte kırılım: hızlı hareket → küçülen / içeride kalan 1-5 mum → son hamle ucu deler ama içeride kapanır → ters yöne giriş.
//  B  Eşit tepe / dip süpürme: aynı yerde en az iki dönüş → fiyat o çizginin ötesine sarkar → çizginin içine geri kapanır → içeri doğru giriş.
//  C  Fibo bölgesi + yutan mum: hareketin 0,618-0,786 geri dönüşünde, hareket yönünde önceki mumu yutan mum → hareket yönünde giriş.
//  Giriş, dönüş mumu kapandıktan sonra fiyat o mumun iğnesinin yarısına geri gelince (en çok 6 mum beklenir). Stop iğnenin hemen ötesi. İlk hedefte yarısı alınır ve stop girişe çekilir; kalanı ikinci hedefte.
// Videodaki kişinin "gözle" kararı (bölge seçimi, erken çıkış, yeniden ekleme) yazılıma birebir geçemez; burada yalnız ölçülebilen kısım vardır.
const { atr, cizimler, createFiboHacim, UCRET } = require('./fibo-hacim');
const ALFA_AD = { A: 'Hız, yavaşlama, sahte kırılım', B: 'Eşit uç süpürme', C: 'Fibo bölgesi + yutan mum' };
const K = Object.freeze({ bacakMum: 12, bacakAtr: 3, bacakOran: 0.6, yavasEnCok: 5, yavasGovde: 0.6, pay: 0.1, igne: 0.5, enAzRisk: 0.002, oran: 2.5, ilkOran: 1, test: 0.5, omur: 6,
  esitPencere: 60, esitFark: 0.35, esitArasi: 5, esitUc: 3, sarkMum: 3, sarkEnAz: 0.05, sarkEnCok: 2.5, aralik: 2, fiboAlt: 0.6, fiboUst: 0.82, fiboKap: 0.786 });
const ort = a => (a.length ? a.reduce((x, z) => x + z, 0) / a.length : 0);

// Kural LONG gibi okunur; SHORT için fiyatlar aynalanır (y = -1). Dönen fiyatlar gerçektir.
const ayna = (b, y) => ({ o: n => y * b[n][1], h: n => (y > 0 ? b[n][2] : -b[n][3]), l: n => (y > 0 ? b[n][3] : -b[n][2]), c: n => y * b[n][4], g: n => Math.abs(b[n][4] - b[n][1]) });
// Dönüş mumu: rengi işlem yönünde ya da işlem yönünün tersine uzun iğnesi var
const donus = (m, i) => m.c(i) > m.o(i) || (Math.min(m.o(i), m.c(i)) - m.l(i)) >= K.igne * Math.max(m.h(i) - m.l(i), 1e-12);

// Tamamlanan kurulumu fiyatlandır. Videolarda giriş mum kapanınca değil, fiyat o mumu geri test edince: seviye = dönüş mumunun kapanışı ile iğnesinin ortası.
// Hedef stopa göre 2,5 kattan yakınsa kurulum sayılmaz (anlatımlarda 2,5-3 kat aranıyor).
function plan(tur, y, b, A, i, m, uc, t1, t2, ek) {
  const kap = m.c(i), giris = kap - K.test * (kap - m.l(i)), stop = uc - K.pay * A[i], risk = giris - stop; if (!(risk > 0) || risk / Math.abs(giris) < K.enAzRisk || !(t2 - giris >= K.oran * risk)) return null;
  if (!(t1 - giris >= K.ilkOran * risk && t1 > kap && t1 < t2)) t1 = kap + (t2 - kap) / 2;
  return { tur, y, durum: 'GIRIS', bir: y * stop, sifir: y * t2, boy: t2 - stop, hedefler: [y * t1, y * t2], giris: y * giris, kapanis: y * kap, ig: y * uc, oran: (t2 - giris) / risk, t0: b[i][0], ...ek };
}
// ---- A ----
function hizliBacak(b, A, m, s2) { // s2 = bacağın son (ana) mumu
  let s = s2; for (let n = s2 - 1; n >= Math.max(1, s2 - K.bacakMum); n--) if (m.h(n) > m.h(s)) s = n; const u = s2 - s; if (u < 2) return null;
  let dip = Infinity, ayni = 0, enB = s, gov = []; for (let n = s; n <= s2; n++) { dip = Math.min(dip, m.l(n)); if (m.c(n) < m.o(n)) { ayni++; gov.push(m.g(n)); if (m.g(n) > m.g(enB) || m.c(enB) >= m.o(enB)) enB = n; } }
  if (ayni < 3 || ayni / (u + 1) < K.bacakOran || m.h(s) - dip < K.bacakAtr * A[Math.max(0, s - 1)] || m.l(s2) > dip + 0.25 * (m.h(s) - dip)) return null;
  return { s, dip, enB, govde: ort(gov), boy: m.h(s) - dip }; }
function kurulumA(b, A, i, y, m) {
  let yakin = null;
  // sahte kırılım i. mumda: i-1'e kadar olan 1-5 yavaş mum; yoksa oluşmakta olan (yavaşlayan) hareket i. mumla birlikte
  for (const son of [i - 1, i]) for (let k = 1; k <= K.yavasEnCok; k++) { const a = son - k, bc = a > 20 ? hizliBacak(b, A, m, a) : null; if (!bc) continue;
    let kutuAlt = bc.dip, ok = true; const G = []; for (let n = a + 1; n <= son; n++) { if (m.c(n) < kutuAlt) { ok = false; break; } kutuAlt = Math.min(kutuAlt, m.l(n)); G.push(m.g(n)); } if (!ok || ort(G) > K.yavasGovde * bc.govde) continue;
    const ek = { hiz: [b[bc.s][0], b[a][0]], yavas: [b[a + 1][0], b[son][0]], cizgi: y * kutuAlt, bas: b[bc.s][0], hizAtr: bc.boy / A[Math.max(0, bc.s - 1)], yavasOran: ort(G) / bc.govde };
    if (son === i) { yakin = yakin || { tur: 'A', y, durum: 'YAVASLADI', t0: b[i][0], ...ek }; continue; }
    if (!(m.l(i) < kutuAlt && m.c(i) > kutuAlt && donus(m, i))) continue;
    const p = plan('A', y, b, A, i, m, m.l(i), m.o(bc.enB), Math.max(m.o(bc.s), m.c(bc.s)), ek); if (p) return p; }
  if (!yakin) { const bc = i > 20 ? hizliBacak(b, A, m, i) : null; if (bc) yakin = { tur: 'A', y, durum: 'HIZLI', t0: b[i][0], hiz: [b[bc.s][0], b[i][0]], cizgi: y * bc.dip, bas: b[bc.s][0], hizAtr: bc.boy / A[Math.max(0, bc.s - 1)] }; }
  return yakin; }
// ---- B ----
function kurulumB(b, A, i, y, m) {
  const U = []; for (let p = Math.max(K.esitUc, i - K.esitPencere); p <= i - K.esitUc; p++) { let ok = true; for (let n = p - K.esitUc; n <= p + K.esitUc; n++) if (n !== p && m.l(n) < m.l(p)) { ok = false; break; } if (ok) U.push(p); }
  let yakin = null;
  for (let q = U.length - 1; q >= 1; q--) { const G = [U[q]]; for (let r = q - 1; r >= 0; r--) if (Math.abs(m.l(U[r]) - m.l(U[q])) <= K.esitFark * A[i] && G[G.length - 1] - U[r] >= K.esitArasi) G.push(U[r]); if (G.length < 2) continue;
    const ilk = G[G.length - 1], E = Math.min(...G.map(n => m.l(n))); let j = -1, bozuk = false; for (let n = ilk + 1; n <= i; n++) if (m.l(n) < E - K.sarkEnAz * A[i]) { j = n; break; } else if (m.c(n) < E) bozuk = true; if (bozuk) continue;
    let ust = -Infinity; for (let n = ilk; n < (j < 0 ? i + 1 : j); n++) ust = Math.max(ust, m.h(n)); if (ust - E < K.aralik * A[i]) continue;
    const ek = { cizgi: y * E, uclar: G.map(n => b[n][0]).reverse(), bas: b[ilk][0], karsi: y * ust, dokunma: G.length };
    if (j < 0) { yakin = yakin || { tur: 'B', y, durum: 'SUPURME_BEKLIYOR', t0: b[i][0], ...ek }; continue; }
    if (j < i - K.sarkMum) continue; let dip = Infinity; for (let n = j; n <= i; n++) dip = Math.min(dip, m.l(n)); if (E - dip > K.sarkEnCok * A[i]) continue; ek.sark = [b[j][0], b[i][0]];
    if (m.c(i) <= E) { yakin = { tur: 'B', y, durum: 'SARKTI', t0: b[i][0], ig: y * dip, ...ek }; continue; }
    if ((j < i && m.c(i - 1) > E) || !donus(m, i)) continue;
    const p = plan('B', y, b, A, i, m, dip, m.c(i) + (ust - m.c(i)) / 2, ust, ek); if (p) return p; }
  return yakin; }
// ---- C ----
function kurulumC(b, A, i, y, m) {
  let yakin = null;
  for (const f of cizimler(b, A, i, y)) { if (f.der < K.fiboAlt || f.der > K.fiboUst || f.kap > K.fiboKap || i - f.q < 2) continue; let w = i; for (let n = f.q + 1; n <= i; n++) if (m.l(n) <= m.l(w)) w = n; if (w < i - 2) continue;
    const ek = { bas: b[f.p][0], fibo: { bir: f.bir, sifir: f.sifir, boy: f.boy, t1: b[f.p][0], t0: b[f.q][0], derin: f.der } }, geri = (y * f.sifir - m.c(i)) / f.boy;
    const yutan = m.c(i) > m.o(i) && m.c(i - 1) < m.o(i - 1) && m.c(i) > m.o(i - 1) && m.o(i) <= m.c(i - 1) + 0.1 * A[i];
    if (yutan && geri >= 0.382) { const p = plan('C', y, b, A, i, m, m.l(w), y * f.sifir, y * f.sifir + 0.236 * f.boy, { ...ek, yutulan: b[i - 1][0] }); if (p) return p; }
    if (geri >= 0.5) yakin = yakin || { tur: 'C', y, durum: 'BOLGEDE', t0: b[i][0], ...ek }; }
  return yakin; }

const SIRA = { GIRIS: 0, SARKTI: 1, YAVASLADI: 2, BOLGEDE: 3, SUPURME_BEKLIYOR: 4, HIZLI: 5 };
// Kapanan i. mumda bütün kurulumlar: tamamlanan (giriş) ve oluşmakta olanlar
function alfaTara(b, A, i, yonler = [1, -1]) {
  const hepsi = []; if (i >= 40) for (const y of yonler) { const m = ayna(b, y); for (const fn of [kurulumA, kurulumB, kurulumC]) { const x = fn(b, A, i, y, m); if (x) hepsi.push(x); } }
  for (const x of hepsi) x.anahtar = x.tur + '|' + x.y + '|' + x.bas + '|' + (x.durum === 'GIRIS' ? x.t0 : 0); hepsi.sort((a, z) => SIRA[a.durum] - SIRA[z.durum] || (z.oran || 0) - (a.oran || 0));
  return { giris: hepsi.filter(x => x.durum === 'GIRIS'), hepsi }; }
// Motorun okuduğu tarama: son 6 mumda tamamlanmış ve hâlâ geçerli kurulumlar (giriş seviyesi, ilk hedef ya da stop henüz görülmemiş) + oluşmakta olanlar
function alfaBekle(b, A, i, yonler, tf, cfg = {}) {
  const acik = x => cfg['kur' + x.tur] !== false, bekleyen = []; let son = { hepsi: [] };
  for (let j = Math.max(40, i - K.omur + 1); j <= i; j++) { const r = alfaTara(b, A, j, yonler); if (j === i) son = r;
    for (const f of r.giris) { if (!acik(f)) continue; let ok = true; for (let n = j + 1; n <= i && ok; n++) { const geri = f.y > 0 ? b[n][3] : b[n][2], ileri = f.y > 0 ? b[n][2] : b[n][3]; if (f.y * geri <= f.y * f.giris || f.y * ileri >= f.y * f.hedefler[0]) ok = false; } if (ok) bekleyen.push({ ...f, bitis: b[j][0] + tf * (1 + K.omur) }); } }
  bekleyen.sort((a, z) => z.oran - a.oran);
  return { bekleyen, tepki: [], hepsi: [...bekleyen, ...son.hepsi.filter(x => x.durum !== 'GIRIS' && acik(x))] }; }
// Grafikteki dolarlar: komisyon düşülmüş; ilk hedefte yarısı, ikinci hedefte kalanı
function alfaDolar({ f, marj, kaldirac, lot = null }) {
  const y = f.y, ort1 = lot ? lot.ort : f.giris, toplam = lot ? lot.toplam : marj * kaldirac / f.giris; if (!(toplam > 0 && ort1 > 0)) return null;
  const net = (fi, q) => y * (fi - ort1) * q - UCRET * q * (fi + ort1), hi = lot ? lot.hi : 0, hedef = []; let kalan = lot ? lot.miktar || 0 : toplam, top = 0; const alinan = new Map();
  if (lot) for (const c of lot.cikislar) { const d = net(c[1], c[2]), h = /^hedef (\d+)$/.exec(c[3] || ''); top += d; if (h) alinan.set(+h[1], [(alinan.get(+h[1])?.[0] || 0) + d, top]); }
  const stop = lot ? lot.stop : f.bir, stopUsd = kalan > 0 ? top + net(stop, kalan) : null;
  f.hedefler.forEach((fi, h) => { const a = alinan.get(h + 1); if (h < hi || !(kalan > 0)) { if (a) hedef.push({ r: h + 1, fiyat: fi, usd: +a[0].toFixed(2), toplam: +a[1].toFixed(2), alindi: true }); return; } const q = h === f.hedefler.length - 1 ? kalan : Math.min(toplam / 2, kalan), d = net(fi, q); kalan -= q; top += d; hedef.push({ r: h + 1, fiyat: fi, usd: +d.toFixed(2), toplam: +top.toFixed(2), alindi: false }); });
  return { marj, kaldirac, boyut: +(marj * kaldirac).toFixed(2), ort: ort1, islem: !!lot, acik: !lot || lot.miktar > 0, hedef, stop: stopUsd === null ? null : { fiyat: stop, usd: +stopUsd.toFixed(2) } }; }

const ALFA_VERSION = 'R2544.386-ALFA';
const ALFA_PROFIL = Object.freeze({ olay: 'ALFA', im: 'ALF', log: 'ALFA', klasor: 'alfa', ayar: 'alfa-strateji.json', surum: ALFA_VERSION, tut: 2 * 36e5, tara: alfaBekle, dolar: alfaDolar, sira: SIRA, kurulum: ['A', 'B', 'C'], adlar: ALFA_AD, hedefSay: 2,
  varsayilan: Object.freeze({ test: true, live: false, tek: false, long: true, hoca: false, fitil: false, topSayi: 20, marginQuote: 40, leverage: 10, maxPositions: 3, zararSiniriUsd: 50, liveAt: null }), sabit: Object.freeze({ tek: false, hoca: false, fitil: false }) });
const createAlfa = o => createFiboHacim({ ...o, profil: ALFA_PROFIL });
module.exports = { alfaTara, alfaBekle, alfaDolar, createAlfa, ALFA_AD, ALFA_KURAL: K, ALFA_PROFIL, ALFA_VERSION, atr };
