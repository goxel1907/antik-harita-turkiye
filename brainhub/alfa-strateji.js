'use strict';
// R2544.385 ALFA STRATEJİ (kullanıcı 29.12.2026: "canlı işlem alınmış videolara bak, bu stratejileri birebir ekle, alfa strateji olarak açık gelsin;
// videodaki grafik durumları da önemli; panelde strateji ve mum grafik anlatımı sihirli Fibo gibi olsun; test iyi giderse tek tuşla canlıya geçsin").
// Kaynak: Alfa Trade Club'ın 45 videoluk canlı işlem listesi (40 anlatım + açılabilen ekran görüntüleri). Kural ölçümden ÖNCE sabitlendi, sonuca bakıp değiştirilmedi.
//  A  Hız, yavaşlama, sahte kırılım: hızlı hareket → küçülen / içeride kalan 1-5 mum → son hamle ucu deler ama içeride kapanır → ters yöne giriş.
//  B  Eşit tepe / dip süpürme: aynı yerde en az iki dönüş → fiyat o çizginin ötesine sarkar → çizginin içine geri kapanır → içeri doğru giriş.
//  C  Fibo bölgesi + yutan mum: hareketin 0,618-0,786 geri dönüşünde, hareket yönünde önceki mumu yutan mum → hareket yönünde giriş.
//  Giriş, dönüş mumu kapandıktan sonra fiyat o mumun iğnesinin yarısına geri gelince (en çok 6 mum beklenir). Stop iğnenin hemen ötesi. İlk hedefte yarısı alınır ve stop girişe çekilir; kalanı ikinci hedefte.
// Videodaki kişinin "gözle" kararı (bölge seçimi, erken çıkış, yeniden ekleme) yazılıma birebir geçemez; burada yalnız ölçülebilen kısım vardır.
const { atr, cizimler, createFiboHacim, UCRET } = require('./fibo-hacim'), { ozellik: ortakEkran, TAKER, MAKER, SURE } = require('./fibo-beyin');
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
  return { tur, y, durum: 'GIRIS', bir: y * stop, sifir: y * t2, boy: t2 - stop, hedefler: [y * t1, y * t2], giris: y * giris, kapanis: y * kap, ig: y * uc, oran: (t2 - giris) / risk, atr: A[i], t0: b[i][0], ...ek };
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

// ---- R2544.391 hacim profili (kullanıcı 30.12: "ayarları videolara göre yapmadık, sadece grafiğe göre hareket ediyor") ----
// Trader'ın giriş onayı: bölge, en çok alım satımın döndüğü fiyatla (hacim profilinin zirvesi) çakışmalı. Trader sayı vermiyor; pencere (son 4 ve 24 saat) ile
// yakınlık (0,5 ATR) ölçümden ÖNCE sabitlendi. Yalnız kapanmış 1 dakikalık mumlar okunur; her mumun hacmi iğneden iğneye aralığına eşit dağıtılır.
// 5 dakikalık mumla aynı hesap işe yaramadı (30.12: 36 günde −151 $; 1 dakikalıkla +447 $): zirvenin yeri 5 dakikalıkta kabaca çıkıyor.
const PROFIL = Object.freeze({ pencere: { s4: 240, s24: 1440 }, kutu: 60, yakin: 0.5, mum: 1441, enAz: 240, bayat: 18e4 });
// b: 1 dk mumlar [t, a, y, d, k, hacim]. Yeni çıkan coinde 24 saat dolmamışsa eldeki kadarı okunur.
function hacimProfil(b, adet, kutu = PROFIL.kutu) {
  const n = b?.length || 0, bas = Math.max(0, n - adet); let ust = -Infinity, alt = Infinity, top = 0; for (let i = bas; i < n; i++) { ust = Math.max(ust, b[i][2]); alt = Math.min(alt, b[i][3]); top += b[i][5]; } if (!(ust > alt && alt > 0 && top > 0)) return null;
  const w = (ust - alt) / kutu, V = new Array(kutu).fill(0), yer = f => Math.max(0, Math.min(kutu - 1, Math.floor((f - alt) / w)));
  for (let i = bas; i < n; i++) { const a = yer(b[i][3]), z = yer(b[i][2]), v = b[i][5] / (z - a + 1); for (let k = a; k <= z; k++) V[k] += v; }
  let m = 0; for (let k = 1; k < kutu; k++) if (V[k] > V[m]) m = k; return { tepe: alt + (m + 0.5) * w, ust, alt, kutu: V }; }
// Kurulumun giriş seviyesi zirvelerden birine yeterince yakın mı (uzak: kurulumun kendi dakikasındaki ortalama mum boyunun katı)
function profilBak(b, f, P = PROFIL) { if (!(f?.atr > 0 && f.giris > 0)) return null; const o = {}; let en = Infinity; for (const [k, adet] of Object.entries(P.pencere)) { const p = hacimProfil(b, adet, P.kutu); if (!p) return null; const u = Math.abs(p.tepe - f.giris) / f.atr; o[k] = { tepe: +p.tepe.toPrecision(8), uzak: +u.toFixed(3) }; en = Math.min(en, u); } return { ...o, uzak: +en.toFixed(3), tamam: en <= P.yakin, at: b[b.length - 1][0] + 6e4 }; }
// Grafiğe çizilen hâli: iki zirve ve 24 saatin yatay çubukları (0-100)
function profilCiz(b) { const a = hacimProfil(b, PROFIL.pencere.s4), g = hacimProfil(b, PROFIL.pencere.s24); if (!a || !g) return null; const m = Math.max(...g.kutu); return { s4: a.tepe, s24: g.tepe, alt: g.alt, ust: g.ust, kutu: g.kutu.map(v => Math.round(100 * v / m)) }; }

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
  f.hedefler.forEach((fi, h) => { const a = alinan.get(h + 1); if (h < hi || !(kalan > 0)) { if (a) hedef.push({ r: h + 1, fiyat: fi, usd: +a[0].toFixed(2), toplam: +a[1].toFixed(2), alindi: true }); return; } const q = f.tek || h === f.hedefler.length - 1 ? kalan : Math.min(toplam / 2, kalan), d = net(fi, q); kalan -= q; top += d; hedef.push({ r: h + 1, fiyat: fi, usd: +d.toFixed(2), toplam: +top.toFixed(2), alindi: false }); });
  return { marj, kaldirac, boyut: +(marj * kaldirac).toFixed(2), ort: ort1, islem: !!lot, acik: !lot || lot.miktar > 0, hedef, stop: stopUsd === null ? null : { fiyat: stop, usd: +stopUsd.toFixed(2) } }; }

// ---- R2544.387 beyin (kullanıcı 29.12: "alfa stratejiyi beyinde öğrenip geliştirecek") ----
// Stratejinin beş ayrı hâli. Sonuç görülmeden ÖNCE sabitlendi; beyin hepsini her sinyalde canlı fiyatta izler. f: videodaki kurulum (giriş, stop, iki hedef).
const ALFA_DUZEN = Object.freeze([
  { id: 'asil', ad: 'Videodaki hâli', yap: f => f },
  { id: 'genis', ad: 'Stop iki kat uzakta', yap: f => ({ ...f, bir: f.giris - 2 * (f.giris - f.bir) }) },
  { id: 'sabit', ad: 'İlk hedeften sonra stop girişe çekilmez', yap: f => ({ ...f, durSabit: true }) },
  { id: 'tekIlk', ad: 'Tamamı ilk hedefte satılır', yap: f => ({ ...f, tek: true, hedefler: [f.hedefler[0], f.hedefler[0]] }) },
  { id: 'tekSon', ad: 'Tamamı ikinci hedefte satılır', yap: f => ({ ...f, tek: true, hedefler: [f.hedefler[1], f.hedefler[1]] }) },
  { id: 'esit', ad: 'Hedef de stop kadar uzakta (1\'e 1)', yap: f => ({ ...f, tek: true, hedefler: [2 * f.giris - f.bir, 2 * f.giris - f.bir] }) }]);
// Giriş anındaki ekran. Akış, RSI ve fonlama işlem yönüne göre okunur: artı = işlemin lehine (LONG'da alıcı fazla, SHORT'ta satıcı fazla)
const ALFA_OZ = [['cvd15', 'işlem yönünde para akışı (15 dk)', '%'], ['cvd60', 'işlem yönünde para akışı (1 saat)', '%'], ['cvd240', 'işlem yönünde para akışı (4 saat)', '%'], ['rsiTf', 'işlem yönünde RSI', ''], ['rsi1s', 'işlem yönünde 1 saatlik RSI', ''], ['hac15', 'son 15 dk hacmi', 'x'], ['oi1s', 'açık pozisyon değişimi (1 saat)', '%'], ['oi4s', 'açık pozisyon değişimi (4 saat)', '%'], ['fon', 'ödenen fonlama', '%'],
  ['gun', 'coinin 24 saatlik değişimi', '%'], ['risk', 'stop uzaklığı', '%'], ['oran', 'hedefin stopa oranı', 'x'], ['dk15', '15 dakikalık kurulum', 'e'], ['kurA', 'hız ve sahte kırılım kurulumu', 'e'], ['kurB', 'eşit uç süpürme kurulumu', 'e'], ['kurC', 'Fibo + yutan mum kurulumu', 'e'], ['uzun', 'LONG işlem', 'e']];
function alfaEkran({ b5 = [], b15 = [], olusan5 = null, dk, tur, f }) { const { cvd15, cvd60, cvd240, rsiTf, rsi1s, hac15 } = ortakEkran({ b5, b15, olusan5, dk, tur, f }), g = b5.length >= 288 ? b5[b5.length - 288] : null;
  return { cvd15, cvd60, cvd240, rsiTf, rsi1s, hac15, oi1s: null, oi4s: null, fon: null, gun: g ? b5[b5.length - 1][4] / g[1] - 1 : null, risk: Math.abs(f.giris - f.bir) / f.giris, oran: f.oran ?? null, dk15: dk === 15 ? 1 : 0, kurA: f.tur === 'A' ? 1 : 0, kurB: f.tur === 'B' ? 1 : 0, kurC: f.tur === 'C' ? 1 : 0, uzun: f.y > 0 ? 1 : 0 }; }
function alfaYonlu(o, y) { if (y > 0) return; for (const k of ['cvd15', 'cvd60', 'cvd240', 'fon']) if (typeof o[k] === 'number') o[k] = -o[k]; for (const k of ['rsiTf', 'rsi1s']) if (typeof o[k] === 'number') o[k] = 100 - o[k]; }
// İzleme: robotun Alfa kuralının aynısı, 1 birimlik planla (sonuç = planlanan boyutun yüzdesi). Giriş ve stop piyasa ücretiyle, hedefler bekleyen emir ücretiyle.
const STOP_MS = 1000, izStop = g => { const y = g.y, sert = g.ort * (1 - y * g.sinir), k = g.hi >= 1 && !g.f.durSabit ? g.ort : g.f.bir; return y * sert > y * k ? sert : k; };
function izAc({ y, f, tur, sinir, uc, at }) { const q = 1 / f.giris, g = { y, f: { bir: f.bir, hedefler: f.hedefler.slice(), durSabit: !!f.durSabit, tek: !!f.tek }, tur, sinir, at, sonAt: at, son: uc, dolu: [0], miktar: q, toplam: q, ort: uc, hi: 0, brut: 0, ucret: uc * q * TAKER, enIyi: 0, enKotu: 0 }; g.stop = izStop(g); return g; }
function izFiyat(_, g, bid, ask, at, mumdan = false) { if (g.bitti) return true; const y = g.y, cik = y > 0 ? bid : ask, sat = (fi, q, oran) => { g.brut += y * (fi - g.ort) * q; g.ucret += fi * q * oran; g.miktar -= q; }, bitir = neden => { g.miktar = 0; g.neden = neden; return (g.bitti = true); }; g.son = cik; g.sonAt = at; const o = y * (cik / g.ort - 1); g.enIyi = Math.max(g.enIyi, o); g.enKotu = Math.min(g.enKotu, o);
  // Stop değdiği anda değil, 1 sn sonraki fiyattan sayılır (29.12 AIOT: yarım saniyede %3 fırladı; değdiği an −2,92 $ derdi, robot −6,06 $ kaybetti). Kapalıyken geçen dakikalar mumdan işlenir: orada mumun ucu sayılır
  if (!g.deg && y * cik <= y * g.stop) g.deg = at; if (g.deg) { if (!mumdan && at - g.deg < STOP_MS) return false; sat(cik, g.miktar, TAKER); return bitir(g.hi >= 1 && !g.f.durSabit ? 'GİRİŞ STOPU' : 'STOP'); }
  while (g.hi < 2 && y * cik >= y * g.f.hedefler[g.hi]) { const hepsi = g.f.tek || g.hi === 1; sat(g.f.hedefler[g.hi], hepsi ? g.miktar : g.toplam / 2, MAKER); g.hi = hepsi ? 2 : 1; g.stop = izStop(g); if (hepsi) return bitir('SON HEDEF'); }
  if (at - g.at > SURE) { sat(cik, g.miktar, TAKER); return bitir('SÜRE'); } return false; }
// Boş hafızayla başlar: yalnız canlı sinyallerden öğrenir. Sinyal çok olduğu için (günde yaklaşık 200) sınav Fibo'dan uzun: 300 sinyal ve en az 3 ayrı gün.
const ALFA_BEYIN = Object.freeze({ surum: 'R2544.391-ALFA-BEYIN', oz: ALFA_OZ, ozellik: alfaEkran, yonlu: alfaYonlu, golge: { ac: izAc, fiyat: izFiyat, mum: null }, hafiza: 1200, sinav: 300, adim: 100, enAzGun: 3, sifirSinavi: true, tEsik: 3, dersN: 150, hedefSay: 2, duzenler: ALFA_DUZEN, tohum: [],
  // R2544.391: hacim zirvesine uzaklığı (pu) yazılmamış kayıtlar eski ayarlardandır; hafızada kalır, sınava girmez. Sınav yeni kuralın sinyalleriyle baştan başlar.
  kendi: x => x.pu !== undefined && !x.izle, eski: x => x.pu === undefined,
  ayni: (x, f) => x.k === x.s + '|' + x.dk + '|' + f.anahtar + '|' + x.tur });

const ALFA_VERSION = 'R2544.391-ALFA';
const ALFA_PROFIL = Object.freeze({ olay: 'ALFA', im: 'ALF', log: 'ALFA', klasor: 'alfa', ayar: 'alfa-strateji.json', surum: ALFA_VERSION, tut: 2 * 36e5, tara: alfaBekle, dolar: alfaDolar, sira: SIRA, kurulum: ['A', 'B', 'C'], adlar: ALFA_AD, hedefSay: 2, beyin: ALFA_BEYIN, duzenler: ALFA_DUZEN, izleSayi: 20,
  // R2544.391 (kullanıcı 30.12): işlem yalnız SHORT, ilk 20 coinde ve yalnız giriş seviyesi hacim zirvesine yakınken açılır. Zirveye uzak SHORT'lar ve bütün LONG'lar izlenir.
  // gecis: kayıtlı ayar eski kuraldan kalmışsa (ilk 3 coin) bir kez yeni kuralın coin sayısına geçer; kullanıcı sonra değiştirirse onun yazdığı kalır.
  profil: Object.freeze({ ...PROFIL, bak: profilBak, ciz: profilCiz }), gecis: Object.freeze({ no: 391, ayar: Object.freeze({ topSayi: 20 }) }),
  varsayilan: Object.freeze({ test: true, live: false, tek: false, long: false, hoca: true, fitil: false, topSayi: 20, marginQuote: 40, leverage: 10, maxPositions: 3, zararSiniriUsd: 50, liveAt: null }), sabit: Object.freeze({ tek: false, fitil: false }) });
const createAlfa = o => createFiboHacim({ ...o, profil: ALFA_PROFIL });
module.exports = { PROFIL, hacimProfil, profilBak, profilCiz, ALFA_DUZEN, ALFA_BEYIN, ALFA_OZ, izAc, izFiyat, alfaTara, alfaBekle, alfaDolar, createAlfa, ALFA_AD, ALFA_KURAL: K, ALFA_PROFIL, ALFA_VERSION, atr };
