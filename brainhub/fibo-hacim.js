'use strict';
// R2544.372 FİBO + HACİM (kullanıcı 24.12: "bunu tek strateji olarak sisteme ekle, ofiste kartını yap, kartta grafikte fibo çekimini de hacmini de anlık göstersin").
// Kaynak: ALFA CRYPTO "sihirli Fibonacci" videosu; kural 24.12 11:20'de sabitlendi (Claud-Work/strateji-deneme/fibo).
//  Çizim : 1 noktası = solundaki en az 8 mumun en uç iğnesi. 0 noktası = o hareketin en uç iğnesi. Hareket ≥ 3,5 ATR ve ≥ 5 mum, içinde yarısı kadar geri çekilme yok.
//  Hacim : hareketin mum başına hacmi öncesindeki 20 mumdan büyük, geri çekilmenin hacmi hareketten küçük.
//  Giriş A (BOLGE): fiyat 0,5 / 0,618 / 0,65'e ilk kez dönünce, her birinde büyüklüğün üçte biri.
//  Giriş B (TEPKI): bölgeye dönüldükten sonra işlem yönünde kapanan, hacmi ve alıcı/satıcı farkı işlem yönünde olan tepki mumu kapanınca, tamamı.
//  Stop  : 0,786'nın ötesinde mum KAPANIŞI; ayrıca borsada bekleyen stop = 1 noktası ya da ortalama girişten %8 (hangisi yakınsa; tasfiyeden önce).
//  Hedef : 0,236 / 0 / −0,236 / −0,5 / −1, her birinde beşte bir. 0 alınınca stop girişe, −0,236 alınınca 0'a, −0,5 alınınca −0,236'ya.
//  Çıkış : yalnız stop ve hedef; erken çıkış yok, JEV yok. Tek istisna (kullanıcı 24.12): önceki 20 mumun ortalamasının 8 katı hacimli, ters yönlü mum.
//  Yön   : kullanıcı 24.12 LONG satırlarının üstünü çizdi → yalnız SHORT (LONG ayrı düğme, KAPALI gelir).
//  Coin  : işlem yalnız O AN ilk topSayi (6 ya da 10) coinden birinde açılır (24 sa en çok yükselen, hacim ≥ 15 M $, yalnız kripto vadeli; kullanıcı 24.12). Listeden düşen coin
//          24 saat izlenir (mumu hazır dursun diye) ama işlem açmaz; açık işlem coin düşse de sürer. 5 ve 15 dakikalık grafik; coin başına 1 işlem.
// Marj, kaldıraç, işlem sayısı kullanıcının rakamıdır; küçültülmez, büyütülmez. TEST ve CANLI aynı koddur.
const fs = require('fs'), path = require('path'), crypto = require('crypto'), { createFiboBeyin } = require('./fibo-beyin');
const FIBO_VERSION = 'R2544.391-FIBO-HACIM';
const SOL = 8, BOY = 3.5, ENAZ = 5, GERI = 150, HEDEF = [0.236, 0, -0.236, -0.5, -1], BOLGE = [0.5, 0.618, 0.65], DUR = 0.786, SINIR = 0.08, GUN = 864e5;
// R2544.382 FİTİL EMRİ (kullanıcı 25.12, FRAX: "üst likiditeyi aldı, ondan sonra sattı; buna bir algoritma yazabilirsin").
//  Ne zaman: ilk işlem stopla kapanınca (TP2'ye hiç varmadan). Yer: 1 noktasının, hareket boyunun %10'u kadar ötesi (1,1). Büyüklük: bir parça = marj × kaldıraç / 3.
//  Hedef: ilk çizimin 0 noktası = alttaki fitilin ucu (TP2), tamamı (kullanıcı 25.12: "alttaki fitilde bulunan likiditeyi hedef aldı"). Stop: 1,336. Emir BORSADA bekler; iğne saniyeler sürdüğü için robotun fiyatı görüp emir yetiştirmesi beklenmez.
//  Çekilir: fiyat 0 noktasına inerse, ilk girişten 24 saat geçerse, coinde yeni işlem açılırsa, coin listeden düşerse, işlem sayısı dolarsa, sistem durursa.
//  Emir 15 dakika ömürlü (GTD) konur, robot çalıştıkça yenilenir: bilgisayar ya da internet kesilirse sahipsiz kalmaz, borsa kendisi siler. Düğmesi KAPALI gelir.
const FITIL = Object.freeze({ gir: 1.1, dur: 1.336, hedef: 0, omur: 9e5, yenile: 24e4, marj: 0.7 }), FITIL_SONRA = /^(1 NOKTASI|0,786 KAPANIŞ|AŞIRI TERS HACİM|%[\d,]+ SINIRI)$/;
const DK = [5, 15], TF = { 5: 3e5, 15: 9e5 }, MUM = { 5: 400, 15: 320 };
const ort = a => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
const sayi = v => (typeof v === 'number' ? (Number.isFinite(v) ? v : null) : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const yuv = (v, n = 4) => (Number.isFinite(v) ? Number(v.toFixed(n)) : null);
const adimAlt = (v, s) => (v > 0 && s > 0 ? Number((Math.floor(v / s + 1e-9) * s).toPrecision(15)) : 0);
const tikle = (v, t, mode) => (v > 0 && t > 0 ? Number(((mode === 'alt' ? Math.floor(v / t + 1e-9) : Math.ceil(v / t - 1e-9)) * t).toPrecision(15)) : null);
// Sayıyı borsaya üslü yazmadan gönder (1e-7 reddedilir)
const metin = v => { const s = String(v); return /e/i.test(s) ? Number(v).toFixed(12).replace(/\.?0+$/, '') : s; };

// ---- kural (saf; mum = [zaman, açılış, yüksek, düşük, kapanış, hacim $, alıcı hacmi $]) ----
function atr(b, n = 14) { const a = []; let e = null; for (let i = 0; i < b.length; i++) { const p = i ? b[i - 1][4] : b[i][1], r = Math.max(b[i][2], p) - Math.min(b[i][3], p); e = e === null ? r : i < n ? (e * i + r) / (i + 1) : e + (r - e) / n; a.push(e); } return a; }
// i. mum kapandığında geçerli çizimler (yalnız o ana kadar olan mumlar okunur)
function cizimler(b, A, i, y) {
  const L = n => (y > 0 ? b[n][3] : -b[n][2]), U = n => (y > 0 ? b[n][2] : -b[n][3]), C = [];
  let enD = Infinity, q = -1;
  for (let p = i; p >= Math.max(SOL, i - GERI); p--) {
    const dip = L(p), aday = dip < enD; if (aday) enD = dip;
    if (aday && q > 0 && q - p >= ENAZ) {
      let sol = true; for (let n = p - SOL; n < p; n++) if (L(n) < dip) { sol = false; break; }
      const boy = U(q) - dip;
      if (sol && boy >= BOY * A[q]) {
        let m = dip, ic = 0; for (let n = p; n <= q; n++) { if (m - dip >= 0.35 * boy) ic = Math.max(ic, (m - L(n)) / boy); m = Math.max(m, U(n)); }
        if (ic < 0.5) { let der = 0, g = -1, kap = 0; for (let n = q + 1; n <= i; n++) { const r = (U(q) - L(n)) / boy; if (r >= 0.5 && g < 0) g = n; der = Math.max(der, r); kap = Math.max(kap, (U(q) - y * b[n][4]) / boy); } C.push({ p, q, g, y, bir: y * dip, sifir: y * U(q), boy, der, kap }); }
      }
    }
    if (q < 0 || U(p) >= U(q)) q = p;
  }
  return C;
}
const sev = (f, r) => f.sifir - f.y * r * f.boy;
// R2544.375 (kullanıcı 24.12: "stop ta zarar, tp1 tp2 tp3 te kâr dolar cinsinden grafikte görünsün; marjı ve kaldıracı ne ayarlarsam ona göre değişsin").
// Açık işlem yoksa: ayardaki marj × kaldıraç, üç parça da bölgeden girerse. Açık işlemde: gerçekten giren miktar ve borsadaki stop. Komisyon düşülmüş.
// R2544.384 (kullanıcı 25.12, CAP): fitil emrinin marjı işlem marjının %70'i, kaldıracı coinin izin verdiği en yüksek. Tek sınır: tasfiye stoptan sonra gelir (bakım marjı + %0,5 pay).
function fitilKaldirac(sat, marj, uzak, taban) { for (let k = Math.floor(Math.max(0, ...(sat || []).map(x => +x.initialLeverage || 0))); k >= taban; k--) { const n = marj * k, d = sat.find(x => n >= +x.notionalFloor && n < +x.notionalCap), b = +d?.maintMarginRatio; if (d && k <= +d.initialLeverage && b > 0 && 1 / k - b - 0.005 >= uzak) return { kaldirac: k, sinir: 1 / k - b - 0.005 }; } return null; }
const UCRET = 0.0005; // CANLI döküm 24.12: BIRB 0,4872 $ / 974 $, WLFI 0,5016 $ / 1.003 $
// Bir hedefin payı = o ana kadar giren toplamın beşte biri. İlk hedef alınana kadar her seferinde yeniden hesaplanır; sonradan giren parça da paya girer.
const payHesap = (kalan, satilan, adim, bol = 5) => Math.max(adim, adim > 0 ? adimAlt((kalan + satilan) / bol, adim) : (kalan + satilan) / bol);
function dolarHesap({ f, marj, kaldirac, sinir = SINIR, adim = 0, lot = null }) {
  const tekHedef = lot?.neden === 'FITIL' || lot?.tur === 'FITIL', y = f.y, net = (fi, q) => y * (fi - ort) * q - UCRET * q * (fi + ort), alinmis = new Map(); let ort, toplam, kalan, stop, hi = 0, top = 0;
  if (lot) { ({ ort, toplam } = lot); kalan = lot.miktar || 0; hi = lot.hi; stop = lot.stop; for (const c of lot.cikislar) { const d = net(c[1], c[2]), h = /^hedef (.+)$/.exec(c[3] || ''); top += d; if (h) alinmis.set(Number(h[1]), [(alinmis.get(Number(h[1]))?.[0] || 0) + d, top]); } }
  else { const Q = BOLGE.map(r => { const q = marj * kaldirac / BOLGE.length / sev(f, r); return adim > 0 ? adimAlt(q, adim) : q; }); toplam = kalan = Q.reduce((a, q) => a + q, 0); if (!(toplam > 0)) return null; ort = Q.reduce((a, q, i) => a + q * sev(f, BOLGE[i]), 0) / toplam; const sert = ort * (1 - y * sinir); stop = y * sert > y * f.bir ? sert : f.bir; }
  const alinan = top, acik = kalan > 0, dur = sev(f, DUR), satilan = lot ? lot.cikislar.reduce((a, c) => a + c[2], 0) : 0, pay = hi > 0 && lot?.pay || payHesap(kalan, satilan, adim), ilk = lot?.hedefKalan ? (hi > 0 ? lot.hedefKalan : Math.max(adim, pay - satilan)) : pay, hedef = []; let m = kalan;
  HEDEF.forEach((r, h) => { if (tekHedef && r !== FITIL.hedef) return; if (h < hi || !acik) { const a = alinmis.get(r); if (a) hedef.push({ r, usd: yuv(a[0], 2), toplam: yuv(a[1], 2), alindi: true }); return; } const q = h === 4 || tekHedef ? m : Math.min(h === hi ? ilk : pay, m); if (!(q > 0)) return; const d = net(sev(f, r), q); m -= q; top += d; hedef.push({ r, usd: yuv(d, 2), toplam: yuv(top, 2), alindi: false }); });
  return { marj, kaldirac, boyut: yuv(marj * kaldirac, 2), ort, parca: lot ? (Array.isArray(lot.dolu) ? lot.dolu.length : lot.dolu) : BOLGE.length, islem: !!lot, acik, hedef,
    stop: acik && stop > 0 ? { fiyat: stop, usd: yuv(alinan + net(stop, kalan), 2), sinir: lot ? null : y * stop > y * f.bir ? yuv(sinir * 100, 1) : null } : null, kapanis: acik && !tekHedef && y * dur > y * stop ? yuv(alinan + net(dur, kalan), 2) : null }; }
// Hacim ölçüleri: hareketten önceki 20 mum, hareket, geri çekilme (mum başına ortalama)
function hacimOlc(b, f, i) {
  const once = ort(b.slice(Math.max(0, f.p - 20), f.p).map(x => x[5])), bacak = ort(b.slice(f.p, f.q + 1).map(x => x[5])), cek = ort(b.slice(f.q + 1, i + 1).map(x => x[5]));
  return { once, bacak, cek, bacakKat: once > 0 ? bacak / once : null, cekKat: bacak > 0 ? cek / bacak : null, ok: bacak > once && cek < bacak };
}
function tepkiMumu(b, f, i) {
  const o = hacimOlc(b, f, i - 1), x = b[i], c = f.y * (f.sifir - x[4]) / f.boy;
  const d = { bacakKat: o.once > 0 ? o.bacak / o.once : 0, cekKat: o.bacak > 0 ? o.cek / o.bacak : 0, tepkiKat: o.cek > 0 ? x[5] / o.cek : 0, delta: x[5] > 0 ? (2 * x[6] - x[5]) / x[5] * f.y : 0, renk: f.y * (x[4] - x[1]) > 0, yer: c };
  d.ok = f.g >= 0 && f.kap <= DUR && c <= DUR && c >= 0.382 && o.bacak > o.once && o.cek > 0 && o.cek < o.bacak && d.tepkiKat > 1 && d.delta > 0 && d.renk; return d;
}
// R2544.381 (kullanıcı 25.12, 15 dk grafikte uçları işaretledi): son 100 adet 15 dk mumunda iki yanındaki 2'şer mumdan uzun, sonradan aşılmamış fitil uçları. Yalnız gösterilir; işlem kararına girmez (ölçüm: 2026-12-25-15DK-FITIL.md).
function fitiller(b, n = 2, W = 100) { const o = [], L = (b || []).slice(-W); for (let i = n; i < L.length - n; i++) for (const [yon, k] of [['ust', 2], ['alt', 3]]) { const u = x => (k === 2 ? x[2] : -x[3]), v = u(L[i]); if (L.slice(i - n, i).every(x => u(x) < v) && L.slice(i + 1).every(x => u(x) <= v)) o.push({ t: L[i][0], yon, fiyat: L[i][k] }); } return o; }
// Bir coin + zaman dilimi için kapanan i. mumda durum: bekleyen bölge girişleri, tepki mumu girişi, ekranda gösterilecek çizimler
function tara(b, A, i, yonler) {
  const bekleyen = [], tepki = [], hepsi = [];
  for (const y of yonler) for (const f of cizimler(b, A, i, y)) {
    const h = hacimOlc(b, f, i), t1 = b[f.p][0], t0 = b[f.q][0], o = { ...f, t1, t0, anahtar: y + '|' + t1 + '|' + t0, hacim: h };
    if (f.g < 0 && f.der < 0.5) { o.durum = h.ok ? 'HAZIR' : 'HACIM_YOK'; if (h.ok) bekleyen.push(o); } else { o.tepki = tepkiMumu(b, f, i); o.durum = o.tepki.ok ? 'TEPKI' : f.kap > DUR ? 'BOZULDU' : 'BOLGEDE'; if (o.tepki.ok) tepki.push(o); }
    hepsi.push(o);
  }
  const sira = (a, z) => z.boy - a.boy; bekleyen.sort(sira); tepki.sort(sira);
  return { bekleyen, tepki, hepsi };
}
const DURUM_SIRA = { TEPKI: 0, HAZIR: 1, BOLGEDE: 2, HACIM_YOK: 3, BOZULDU: 4 };

// ---- ayar ----
const VARSAYILAN = Object.freeze({ test: true, live: false, tek: true, long: false, hoca: true, fitil: false, topSayi: 6, marginQuote: 70, leverage: 10, maxPositions: 5, zararSiniriUsd: 150, liveAt: null });
// R2544.385: aynı motor iki strateji çalıştırır. Profil yalnız adları, dosyaları ve kuralı değiştirir; emir, stop, hedef ve denetim yolu tektir. Alfa stratejisinin profili alfa-strateji.js içindedir.
const FIBO_PROFIL = Object.freeze({ olay: 'FIBO_HACIM', im: 'FBH', log: 'FIBO+HACIM', klasor: 'fibo-hacim', ayar: 'fibo-hacim.json', surum: FIBO_VERSION, varsayilan: VARSAYILAN, sabit: {}, tut: GUN, tara: null, sira: DURUM_SIRA, kurulum: null });
const ayarYolu = (root, P = FIBO_PROFIL) => path.join(root, 'config', P.ayar);
function ayarDuzelt(c = {}, P = FIBO_PROFIL) { const V = P.varsayilan, n = (k, a, z) => { const x = sayi(c[k]); return x === null ? V[k] : Math.max(a, Math.min(z, x)); }, ac = k => (typeof c[k] === 'boolean' ? c[k] : V[k]);
  return { test: ac('test'), live: c.live === true, tek: ac('tek'), long: ac('long'), hoca: ac('hoca'), fitil: ac('fitil'), topSayi: Math.round(n('topSayi', 3, 20)), marginQuote: n('marginQuote', 5, 100000), leverage: Math.round(n('leverage', 10, 20)), maxPositions: Math.round(n('maxPositions', 1, 10)), zararSiniriUsd: n('zararSiniriUsd', 0, 100000), liveAt: typeof c.liveAt === 'string' ? c.liveAt : null, ...P.sabit, ...(P.kurulum ? Object.fromEntries(P.kurulum.map(k => ['kur' + k, c['kur' + k] !== false])) : {}), ...(P.duzenler ? { duzen: P.duzenler.some(x => x.id === c.duzen) ? c.duzen : 'asil' } : {}), ...(P.gecis ? { kuralNo: sayi(c.kuralNo) ?? P.gecis.no } : {}) }; }
// gecis (R2544.391): kural değişince ona bağlı ayar (coin sayısı) kayıtlı dosyada bir kez yenilenir; öbür ayarlar kullanıcının yazdığı gibi kalır
function readConfig(root, P = FIBO_PROFIL) { try { const c = JSON.parse(fs.readFileSync(ayarYolu(root, P), 'utf8').replace(/^\uFEFF/, '')); if (P.gecis && !(sayi(c.kuralNo) >= P.gecis.no)) Object.assign(c, P.gecis.ayar, { kuralNo: P.gecis.no }); return ayarDuzelt(c, P); } catch { return ayarDuzelt({}, P); } }

function createFiboHacim({ root, transport, credentials = () => null, credentialsReady = c => !!c, armed = () => false, entryAllowed = () => true, testMode = () => true, topUp = async () => {}, balance = () => null, symbolBusy = () => false,
  tickerRows = () => [], license = null, journal: defter = () => {}, onLesson = null, log = () => {}, clock = () => Date.now(), fetchImpl = globalThis.fetch, WebSocketImpl = globalThis.WebSocket, dataDir = null, autoTimers = true, profil: P = FIBO_PROFIL, ortakKaldirac = null, komsuMesgul = () => false } = {}) {
  const journal = (k, ...a) => defter(k.replace(/^FIBO_HACIM/, P.olay), ...a), ALFA = !!P.tara, SIRA = P.sira, PR = P.profil || null;
  const dir = dataDir || path.join(root, 'data', P.klasor); try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  const F = 'https://fapi.binance.com', MWS = 'wss://fstream.binance.com/market/ws', PWS = 'wss://fstream.binance.com/public/ws';
  const dosya = { acik: path.join(dir, 'acik.json'), evren: path.join(dir, 'evren.json'), biten: path.join(dir, 'kullanilan.json'), fitil: path.join(dir, 'fitil-emri.json') };
  const oku = (f, d) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return d; } };
  const yaz = (f, v) => { try { fs.writeFileSync(f + '.tmp', JSON.stringify(v)); fs.renameSync(f + '.tmp', f); } catch (e) { hata('dosya', e); } };
  let cfg = readConfig(root, P), sonHata = null, basladi = false, zamanlar = [], rid = 1;
  const hata = (n, e) => { const k = e?.body?.code, m = e?.body?.msg; sonHata = { at: clock(), ne: n + ': ' + String(e?.message || e).slice(0, 140) + (k != null || m ? ' (' + [k, m].filter(x => x != null && x !== '').join(' ').slice(0, 120) + ')' : '') }; log(P.log + ' ' + sonHata.ne); };
  // Borsanın saati: PC saati ileri ya da geri olabilir (24.12: 1,5 sn ileriydi). Mumun kapandığına borsanın saatiyle karar verilir.
  let fark = 0, farkAt = 0; const sunucu = () => clock() + fark, saatOku = e => { const v = sayi(e) - clock(); if (!Number.isFinite(v) || !(sayi(e) > 0)) return; if (!farkAt || v > fark || clock() - farkAt > 60e3) { fark = v; farkAt = clock(); } };
  const kip = () => (testMode() ? 'TEST' : 'LIVE');
  const ters = { kat: 8 }; // kullanıcı 24.12: "erken çıkma yok, TP'ye beklenecek; hacimde aşırı ters bir durum olmazsa kapatılmayacak"
  const lots = new Map(), mum = new Map(), olusan = new Map(), px = new Map(), tablo = new Map(), kilit = new Set(), sembol = new Map(), hazir = new Map(), bekle = new Map(), engelSay = {}, sonIslem = [];
  const evren = new Map(), kapali = [];
  let evrenBas = null, evrenDolu = false, exAt = 0, hedge = { at: 0, kip: null, v: false }, mws = null, abone = new Set(), pabone = new Set(), mAt = 0, posAt = 0, sorAt = 0, saatAt = 0, yonetiyor = false, evrenAt = 0;
  for (const l of oku(dosya.acik, [])) if (l && l.id && l.sym) { l.durum = 'ACIK'; l.kapaniyor = l.isliyor = false; l.stopAlti = null; l.hedefBekle = l.girisBekle = l.tpBekle = l.tpSor = 0; lots.set(l.sym, l); }
  const fitil = new Map(oku(dosya.fitil, []).filter(e => e?.id && e.sym && e.f && lots.get(e.sym)?.id !== e.id && (e.emir || e.bitis > clock())).map(e => [e.sym, { ...e, bekle: 0, sorAt: 0, mesgul: false }])); // R2544.382
  { const e = oku(dosya.evren, null); if (e && Array.isArray(e.son)) { for (const [s, t] of e.son) if (clock() - t < P.tut) evren.set(s, t); evrenBas = sayi(e.bas); if (!(clock() - (sayi(e.at) || 0) < 20 * 6e4)) evrenBas = null; } }
  const kullanilan = new Map(oku(dosya.biten, []).filter(x => Array.isArray(x) && clock() - x[1] < 3 * GUN));
  try { for (const f of fs.readdirSync(dir).filter(x => /^kapanan-\d{4}-\d{2}-\d{2}\.jsonl$/.test(x)).sort()) for (const s of fs.readFileSync(path.join(dir, f), 'utf8').split('\n')) if (s.trim()) try { kapali.push(JSON.parse(s)); } catch {} } catch {}
  const kaydet = () => yaz(dosya.acik, [...lots.values()]);
  // R2544.379 (kullanıcı 25.12): stratejinin kendi beyni. Her sinyalde tahminini önce yazar, sonucunu canlı fiyatta izler, öğrenir. Emirden SONRA çalışır, hiçbir girişi engellemez; hata verirse strateji onsuz sürer.
  const kisaGet = async u => { const r = await fetchImpl(F + u, { signal: AbortSignal.timeout(2500) }); if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); };
  const ekVeri = async (s, at) => { const [o, f] = await Promise.all([kisaGet(`/futures/data/openInterestHist?symbol=${s}&period=5m&limit=50`).catch(() => []), kisaGet(`/fapi/v1/fundingRate?symbol=${s}&limit=2`).catch(() => [])]); const O = (Array.isArray(o) ? o : []).filter(x => +x.timestamp <= at && +x.sumOpenInterest > 0), v = t => { const x = O.filter(z => +z.timestamp <= t).pop(); return x && t - x.timestamp < 9e5 ? +x.sumOpenInterest : null; }, a = v(at), b = v(at - 36e5), c = v(at - 144e5), n = Array.isArray(f) ? f : [], son = n[n.length - 1];
    return { oi1s: a && b ? a / b - 1 : null, oi4s: a && c ? a / c - 1 : null, fon: son ? +son.fundingRate * 8 / Math.max(1, n.length > 1 ? Math.round((son.fundingTime - n[n.length - 2].fundingTime) / 36e5) : 8) : null }; };
  ekVeri.mum1 = async (s, t) => (await jget(`/fapi/v1/klines?symbol=${s}&interval=1m&startTime=${t}&limit=1000`)).map(mumYap);
  let beyin = null; try { beyin = createFiboBeyin({ dir: path.join(dir, 'beyin'), kural: P.beyin || null, duzen: () => cfg.duzen || 'asil', K: { BOLGE, HEDEF, DUR }, clock, log, mumlar: s => ({ b5: mum.get(s + '|5'), b15: mum.get(s + '|15'), olusan5: olusan.get(s + '|5') }), sorgu: autoTimers ? ekVeri : null, boyut: () => cfg.marginQuote * cfg.leverage }); } catch (e) { hata('beyin', e); }
  const beyinde = fn => { if (beyin) setImmediate(() => { try { fn(); } catch (e) { hata('beyin', e); } }); };
  // Çırakken: karar emirden sonra yazılır, cevap beklenmez. Akıl hocasıyken: cevap anında alınır (ölçülen süre 1 ms'nin altında), yalnız GİRME girişi durdurur. Hata olursa strateji sürer.
  function beyneSor(s, dk, f, parca, tur, engel, izle = false) { const p = px.get(s); if (!beyin || !p) return null; const uc = f.y > 0 ? p.ask : p.bid, ist = { s, dk, f, parca, tur, uc, engel, sinir: hazir.get(kip() + '|' + s + '|' + cfg.leverage)?.sinir || Math.min(SINIR, 1 / cfg.leverage - 0.03), ...(ALFA ? { izle, sira: siraNo(s) || null } : {}), ...(PR ? { pu: profilNe(s, f)?.uzak ?? null } : {}) };
    if (!engel && cfg.hoca && beyin.hocaMi()) { try { return beyin.denetle(ist) === 'GIRME' ? 'BEYIN_GIRME' : null; } catch (e) { hata('beyin', e); return null; } }
    if (beyin.gordu(s, dk, f, tur) || (engel && beyin.doluMu(s, izle))) return null; beyinde(() => beyin.sinyal(ist)); return null; }
  const not = (ne, sym, ek = {}) => { sonIslem.unshift({ at: clock(), ne, sym, ...ek }); sonIslem.length = Math.min(sonIslem.length, 40); };
  const engelle = (r, sym = null) => { engelSay[r] = (engelSay[r] || 0) + 1; if (sym) not('ENGEL', sym, { neden: r }); return { ok: false, reason: r }; };
  // Saat reddi (-1021) işlenmemiş istektir: saat eşitlenir, istek bir kez daha gönderilir
  const call = async (m, ep, params) => { const git = () => transport._fetchJson(m, ep, { params, credentials: credentials(), signed: true }); try { return await git(); } catch (e) { if (Number(e?.body?.code) !== -1021 || typeof transport._syncServerTime !== 'function') throw e; await transport._syncServerTime(); return await git(); } };
  const dolumFiyat = r => { const a = sayi(r?.avgPrice), q = sayi(r?.executedQty), t = sayi(r?.cumQuote); return a > 0 ? a : t > 0 && q > 0 ? t / q : null; };
  const acikMi = c => (kip() === 'TEST' ? c.test : c.live);
  // R2544.390: Alfa iki yönü de izler; kapalı yönde işlem açmaz (bkz. acilir)
  const yonler = () => (ALFA || cfg.long ? [-1, 1] : [-1]);
  const lotSayi = () => [...lots.values()].filter(l => l.mode === kip()).length + [...kilit].filter(s => !lots.has(s)).length;

  // ---- ayar ----
  function setConfig(p = {}) { const once = cfg, y = { ...cfg };
    for (const k of ['test', 'live', 'tek', 'long', 'hoca', 'fitil', ...(P.kurulum || []).map(x => 'kur' + x)]) if (typeof p[k] === 'boolean') y[k] = p[k]; for (const k of ['topSayi', 'marginQuote', 'leverage', 'maxPositions', 'zararSiniriUsd']) if (sayi(p[k]) !== null) y[k] = sayi(p[k]);
    // R2544.387: stratejinin başka bir hâline yalnız beynin sınavını geçtiyse ve kullanıcı düğmeye basarsa geçilir. Açık işlemler açıldıkları hâlle sürer.
    if (typeof p.duzen === 'string' && P.duzenler && beyin?.denemeGecti(p.duzen)) y.duzen = p.duzen;
    // Zarar sayacı ilk CANLI'da başlar; yalnız sınır rakamı değişince sıfırlanır (marj kaydetmek ya da yeniden başlatmak sıfırlamaz)
    if ((p.live === true && !once.liveAt) || (sayi(p.zararSiniriUsd) !== null && sayi(p.zararSiniriUsd) !== once.zararSiniriUsd)) y.liveAt = new Date(clock()).toISOString();
    cfg = ayarDuzelt(y, P); try { fs.mkdirSync(path.join(root, 'config'), { recursive: true }); fs.writeFileSync(ayarYolu(root, P) + '.tmp', JSON.stringify(cfg, null, 1)); fs.renameSync(ayarYolu(root, P) + '.tmp', ayarYolu(root, P)); } catch (e) { hata('ayar', e); }
    if (once.topSayi !== cfg.topSayi) { siraAt = 0; evrenAt = 0; } hazir.clear(); if (['long', 'duzen', ...(P.kurulum || []).map(x => 'kur' + x)].some(k => once[k] !== cfg[k])) for (const s of evren.keys()) for (const dk of DK) yenidenTara(s, dk); return cfg; }
  // Bu anahtar açıkken sistemde yalnız FİBO + HACİM işlem açar (öbür hatların yeni girişi transport kapısında da durur)
  const tekMi = () => cfg.tek === true;
  const zarar = () => { const t = Date.parse(cfg.liveAt || ''); return kapali.filter(x => x.mode === 'LIVE' && (!Number.isFinite(t) || x.cikisAt >= t)).reduce((a, x) => a + (x.net || 0), 0); };
  function girisEngeli() { if (!acikMi(cfg)) return kip() === 'TEST' ? 'TEST_ANAHTARI_KAPALI' : 'CANLI_ANAHTARI_KAPALI'; if (!armed()) return 'SISTEM_CALISMIYOR'; if (!entryAllowed()) return 'SISTEM_DURDURULUYOR';
    if (license) { let r = null; try { r = license.canOpenNewTrades?.(); } catch {} if (r && r.ok === false) return 'LISANS'; }
    if (!credentialsReady(credentials())) return 'BORSA_ANAHTARI_YOK'; if (kip() === 'LIVE' && cfg.zararSiniriUsd > 0 && zarar() <= -cfg.zararSiniriUsd) return 'ZARAR_SINIRI'; if (lotSayi() >= cfg.maxPositions) return 'ISLEM_SAYISI_DOLU'; return null; }

  // ---- veri ----
  const jget = async u => { for (let d = 0; ; d++) { try { const r = await fetchImpl(F + u, { signal: AbortSignal.timeout(9000) }); if (!r.ok) throw new Error('HTTP ' + r.status); return await r.json(); } catch (e) { if (d >= 2) throw e; await new Promise(z => setTimeout(z, 700 * (d + 1))); } } };
  const mumYap = k => [+k[0], +k[1], +k[2], +k[3], +k[4], +k[7], +k[10]];
  async function sembolOku() { const now = clock(); if (sembol.size && now - exAt < 36e5) return; const I = await jget('/fapi/v1/exchangeInfo'); exAt = now;
    for (const s of I.symbols || []) if (/^[A-Z0-9]{1,24}USDT$/.test(s.symbol) && s.contractType === 'PERPETUAL' && s.underlyingType === 'COIN' && s.quoteAsset === 'USDT' && s.status === 'TRADING') { const by = t => (s.filters || []).find(x => x.filterType === t) || {}, m = by('MARKET_LOT_SIZE'), l = by('LOT_SIZE');
      sembol.set(s.symbol, { tik: sayi(by('PRICE_FILTER').tickSize), adim: Math.max(sayi(l.stepSize) || 0, sayi(m.stepSize) || 0), enAz: Math.max(sayi(l.minQty) || 0, sayi(m.minQty) || 0), enAzDolar: sayi(by('MIN_NOTIONAL').notional) || 5 }); } }
  // Program yeni açıldıysa son 24 saatin Top 6'sı borsanın 15 dk mumlarından çıkarılır (bir kez)
  async function evrenDoldur() { await sembolOku(); const now = clock(), son = Math.floor(now / 9e5) * 9e5, T = new Map((await jget('/fapi/v1/ticker/24hr')).map(x => [x.symbol, +x.quoteVolume])), C = [...sembol.keys()].filter(s => (T.get(s) || 0) >= 7e6), K = new Map(); let q = 0;
    await Promise.all([0, 1, 2, 3].map(async () => { while (q < C.length) { const s = C[q++]; try { K.set(s, new Map((await jget(`/fapi/v1/klines?symbol=${s}&interval=15m&endTime=${son - 1}&limit=196`)).map(k => [k[0], [+k[4], +k[7]]]))); } catch {} } }));
    for (let t = son - GUN; t <= son; t += 9e5) { const L = []; for (const [s, m] of K) { const c = m.get(t - 9e5), e = m.get(t - GUN - 9e5); if (!c || !e || c[0] <= e[0]) continue; let v = 0; for (let x = t - GUN; x < t; x += 9e5) { const z = m.get(x); if (z) v += z[1]; } if (v >= 15e6) L.push([s, c[0] / e[0]]); } L.sort((a, z) => z[1] - a[1]); for (const [s] of L.slice(0, cfg.topSayi)) evren.set(s, Math.max(evren.get(s) || 0, t)); }
    evrenBas = son - GUN; evrenDolu = true; }
  let sira6 = [], siraAt = 0;
  // O ANKİ sıralama: son 24 saatte en çok yükselen coinler (hacim ≥ 15 M $). İşlem ilk cfg.topSayi coinde açılır; Alfa daha uzun bir listeyi (izleSayi) izler.
  function siraOku() { const now = clock(); let R = []; try { R = tickerRows() || []; } catch {}
    return R.map(x => ({ s: x.symbol || x.sym, g: sayi(x.priceChangePercent ?? x.gain), v: sayi(x.quoteVolume ?? x.vol), at: sayi(x.updatedAt) })).filter(x => !(x.at !== null && now - x.at > 12e4) && sembol.has(x.s) && x.v >= 15e6 && x.g > 0).sort((a, z) => z.g - a.g).slice(0, Math.max(cfg.topSayi, P.izleSayi || 0)); }
  // Yeni işlem yalnız şu an listede olan coinde açılır (kullanıcı 24.12). En çok 1 sn eski sıralamayla bakar; açık işlem listeden düşse de stop ve hedefleriyle sürer.
  function siraNo(s) { const now = clock(); if (now - siraAt >= 1000 || now < siraAt) { const L = siraOku(); if (L.length >= 3) { sira6 = L; siraAt = now; } else if (now - siraAt > 12e4) return 0; } return sira6.findIndex(x => x.s === s) + 1; }
  function listede(s) { const n = siraNo(s); return n > 0 && n <= cfg.topSayi; }
  // R2544.390 (kullanıcı 29.12): Alfa yalnız ilk topSayi coinde ve açık yönde işlem açar. Öbür coinler ve kapalı yön yalnız izlenir: beyin sonucunu yazar, emir gitmez. pay: hazırlıkta sınırdaki coinler de sayılır.
  function yerinde(s, f, pay = 0) { if (!ALFA) return true; const n = siraNo(s); return n > 0 && n <= cfg.topSayi + pay && (f.y < 0 || cfg.long); }
  // R2544.391: girişi tamamlanan kurulum ayrıca hacim zirvesine yakın olmalı (TEST ve CANLI aynı yoldan geçer)
  const acilir = (s, f) => yerinde(s, f) && (!PR || profilNe(s, f)?.tamam === true);
  const izlendi = new WeakSet(), izleNeden = (s, f) => (ALFA && f.y > 0 && !cfg.long ? 'YON_KAPALI' : !PR || !yerinde(s, f) ? 'LISTEDE_DEGIL' : profilNe(s, f) ? 'PROFIL_DISI' : 'PROFIL_YOK');
  function izleYaz(s, dk, f) { if (izlendi.has(f)) return; izlendi.add(f); const r = izleNeden(s, f); engelSay[r] = (engelSay[r] || 0) + 1; beyneSor(s, dk, f, [0], 'ALFA', r, true); }
  function evrenIsle(now = clock()) { const L = siraOku();
    if (L.length >= 3) { sira6 = L; siraAt = now; for (const x of L) evren.set(x.s, now); } for (const [s, t] of evren) if (now - t > P.tut && !lots.has(s) && !fitil.has(s) && !beyin?.izleniyorMu(s)) { evren.delete(s); for (const dk of DK) { mum.delete(s + '|' + dk); olusan.delete(s + '|' + dk); tablo.delete(s + '|' + dk); } }
    yaz(dosya.evren, { bas: evrenBas ?? now, at: now, son: [...evren] }); if (evrenBas === null) evrenBas = now; return L; }
  const yukleniyor = new Set(), dak = new Map(), profilAn = new WeakMap(), profilSon = new Map(), profilCizim = new Map();
  async function mumYukle(s, dk) { const k = s + '|' + dk; if (yukleniyor.has(k)) return; yukleniyor.add(k); try { const R = (await jget(`/fapi/v1/klines?symbol=${s}&interval=${dk}m&limit=${MUM[dk]}`)).map(mumYap), now = sunucu(); let son = R[R.length - 1];
      if (son && son[0] + TF[dk] > now) { olusan.set(k, R.pop()); son = R[R.length - 1]; } if (son && now - son[0] - TF[dk] < 1500) { yukleniyor.delete(k); setTimeout(() => mumYukle(s, dk), 1600).unref?.(); return; } /* yeni kapanan mumun son hacmi kesinleşsin */
      const eski = mum.get(k), sonEski = eski?.length ? eski[eski.length - 1][0] : null; mum.set(k, R); if (R.length && R[R.length - 1][0] !== sonEski) await mumKapandi(s, dk, true); else yenidenTara(s, dk); } catch (e) { hata('mum ' + k, e); } finally { yukleniyor.delete(k); } }

  // ---- R2544.391 hacim profili ----
  // Dinlenen her coinin son 24 saatlik 1 dakikalık mumları bellekte durur: bir kez indirilir, sonra canlı akışla uzar. Karar anında ağa gidilmez.
  async function dakikaYukle(s) { const k = s + '|1'; if (!PR || yukleniyor.has(k)) return; yukleniyor.add(k); try { const son = dak.get(s)?.at(-1)?.[0], ek = son && sunucu() - son < 90 * 6e4, R = (await jget(`/fapi/v1/klines?symbol=${s}&interval=1m&` + (ek ? `startTime=${son + 6e4}&limit=99` : `limit=${PR.mum + 1}`))).map(mumYap).filter(x => x[0] + 6e4 + 1500 <= sunucu()), b = ek ? dak.get(s) || [] : [];
      for (const x of R) if (!b.length || x[0] > b[b.length - 1][0]) b.push(x); while (b.length > PR.mum) b.shift(); if (b.length) dak.set(s, b); } catch (e) { hata('dakika ' + s, e); } finally { yukleniyor.delete(k); } }
  function dakikaGeldi(s, x) { const b = dak.get(s), son = b?.at(-1)?.[0]; if (!son || x[0] <= son) return; if (x[0] !== son + 6e4) { dakikaYukle(s); return; } b.push(x); while (b.length > PR.mum) b.shift(); }
  const dakikaTaze = s => { const t = dak.get(s)?.at(-1)?.[0]; return !!t && dak.get(s).length >= PR.enAz && sunucu() - t - 6e4 <= PR.bayat; };
  function dakikaBak() { if (PR) for (const s of abone) { const t = dak.get(s)?.at(-1)?.[0]; if (!t || sunucu() - t - 6e4 > 9e4) dakikaYukle(s); } } // işlemsiz dakikada akış mum göndermez: eksik kalan tamamlanır
  // Zirve dakikada bir yeniden hesaplanır. Fiyat giriş seviyesine ilk değdiğinde (kesin) çıkan sonuç o kurulum için değişmez; işlemin kaydına da o yazılır.
  function profilNe(s, f, kesin = false) { if (!PR || f?.durum !== 'GIRIS') return null; const k = s + '|' + f.anahtar + '|' + f.giris, v = profilSon.get(k); if (v) { if (!f.profil) f.profil = v; return v; } if (!dakikaTaze(s)) return null;
    const b = dak.get(s), t = b[b.length - 1][0]; let a = profilAn.get(f); if (a?.t !== t) { a = { t, v: PR.bak(b, f) }; profilAn.set(f, a); }
    if (kesin && a.v) { f.profil = a.v; profilSon.set(k, a.v); if (profilSon.size > 2000) profilSon.delete(profilSon.keys().next().value); } return a.v; }
  function profilGrafik(s) { if (!PR || !dakikaTaze(s)) return null; const b = dak.get(s), t = b[b.length - 1][0]; let a = profilCizim.get(s); if (a?.t !== t) { a = { t, v: PR.ciz(b) }; profilCizim.set(s, a); } return a.v; }

  // Hacim denetimi: kapanan her mum 6 sn sonra borsadan ikinci kez okunur; farklıysa düzeltilir ve çizim yeniden taranır
  const denetim = { bakilan: 0, duzeltilen: 0, at: null, son: null }, denetlenen = new Map(); let denetliyor = false;
  function mumKarsilastir(s, dk, R) { const a = s + '|' + dk, b = mum.get(a); let duz = 0; if (!b?.length) return 0;
    for (const z of R) { if (z[0] + TF[dk] + 4000 > sunucu()) continue; const i = b.findIndex(x => x[0] === z[0]); if (i < 0) continue; denetim.bakilan++; if (b[i].some((v, j) => Math.abs(v - z[j]) > 1e-9 * Math.max(1, Math.abs(z[j])))) { denetim.son = { sym: s, dk, mum: z[0], eski: b[i][5], yeni: z[5] }; b[i] = z; duz++; } }
    denetim.at = clock(); if (duz) { denetim.duzeltilen += duz; journal('FIBO_HACIM_MUM_DUZELTILDI', s, denetim.son); yenidenTara(s, dk); } return duz; }
  async function denetle() { if (denetliyor) return; const is = []; for (const s of abone) for (const dk of DK) { const b = mum.get(s + '|' + dk), t = b?.[b.length - 1]?.[0]; if (t && denetlenen.get(s + '|' + dk) !== t && sunucu() - t - TF[dk] > 6000) is.push([s, dk, t]); } if (!is.length) return;
    denetliyor = true; try { await Promise.all([0, 1, 2].map(async () => { for (let x; (x = is.shift());) { const [s, dk, t] = x; try { mumKarsilastir(s, dk, (await jget(`/fapi/v1/klines?symbol=${s}&interval=${dk}m&limit=5`)).map(mumYap)); denetlenen.set(s + '|' + dk, t); } catch (e) { hata('hacim denetimi ' + s, e); } } })); } finally { denetliyor = false; } }

  // ---- akış ----
  const yolla = (ws, m, p) => { if (ws && ws.readyState === 1) for (let i = 0; i < p.length; i += 50) ws.send(JSON.stringify({ method: m, params: p.slice(i, i + 50), id: rid++ })); };
  const kanal = s => (PR ? [...DK, 1] : DK).map(d => `${s.toLowerCase()}@kline_${d}m`);
  // R2544.388 (29.12 ölçümü): '@bookTicker' yayını hareketli coinlerde geride kalıyor (45 sn'de gecikme 0,9 sn'den 21 sn'ye çıktı, fiyat %0,77'ye kadar yanlıştı); aynı anda
  // '@depth5@100ms' 0,14 sn'de kaldı. Alış-satış artık oradan okunur ve yaşı GELİŞ anından değil borsadaki saatinden sayılır: 1,5 sn'den geç gelen fiyat karara girmez,
  // yerine mum yayını, o da susarsa Binance sorgusu geçer. Sıra dışı gelen eski mesaj yeni fiyatı ezmez.
  const defterKanal = s => s.toLowerCase() + '@depth5@100ms', defterE = new Map(), gecikme = { son: null, enCok: 0, atlanan: 0, gelen: 0, bas: 0 }; // enCok: içinde bulunulan dakika
  function defterGeldi(d) { const bid = +(Array.isArray(d.b) ? d.b[0]?.[0] : d.b), ask = +(Array.isArray(d.a) ? d.a[0]?.[0] : d.a), E = sayi(d.E); if (!(bid > 0 && ask > 0)) return null;
    if (E > 0) { if (E < (defterE.get(d.s) || 0)) return null; defterE.set(d.s, E); } const gec = farkAt && E > 0 ? Math.max(0, sunucu() - E) : 0; if (clock() - gecikme.bas > 60000) { gecikme.bas = clock(); gecikme.enCok = 0; } gecikme.gelen++; gecikme.son = Math.round(gec); gecikme.enCok = Math.max(gecikme.enCok, gecikme.son);
    if (gec > 1500) { gecikme.atlanan++; return null; } return fiyatGeldi(d.s, bid, ask, clock() - gec, 'DEFTER'); }
  // Bağlantı 25 sn sessiz kalırsa yenilenir; süre bağlanmaya başlandığı andan sayılır (kurulmakta olan bağlantı kesilmez). Üst üste kopmada ara 1,5 sn'den 30 sn'ye uzar.
  let kopma = 0;
  function baglan() { if (!WebSocketImpl || !basladi) return; mAt = clock(); const yeniden = () => setTimeout(baglan, Math.min(30000, 1500 * 2 ** Math.min(5, kopma++))).unref?.(); let w; try { w = new WebSocketImpl(MWS); } catch (e) { hata('akış', e); yeniden(); return; } mws = w;
    w.onopen = () => { mAt = clock(); yolla(w, 'SUBSCRIBE', [...abone].flatMap(kanal)); for (const s of abone) { for (const dk of DK) mumYukle(s, dk); dakikaYukle(s); } };
    w.onmessage = ev => { let d; try { d = JSON.parse(ev.data); } catch { return; } kopma = 0; mAt = clock(); if (d?.e === 'kline' && d.k) { saatOku(d.E); mumGeldi(d.s, d.k); } };
    w.onerror = () => {}; w.onclose = () => { if (basladi && mws === w) { mws = null; yeniden(); } }; }
  // R2544.389 (29.12 ölçümü, 48 coin): alış-satış tek bağlantıdan gelince ortanca 1,6-5,7 sn geride kaldı (Fibo canlıda 20 sn'ye kadar); 8'erli bağlantılarda 0,15-0,22 sn.
  // Her bağlantı en çok HAT coin dinler; kopan ya da susan bağlantı tek başına yenilenir, öbürleri sürer.
  const HAT = 8, hatlar = [];
  function hatBagla(h) { if (!WebSocketImpl || !basladi || h.w || !hatlar.includes(h)) return; h.at = clock(); const yeniden = () => setTimeout(() => hatBagla(h), Math.min(30000, 1500 * 2 ** Math.min(5, h.kopma++))).unref?.(); let w; try { w = new WebSocketImpl(PWS); } catch (e) { hata('akış', e); yeniden(); return; } h.w = w;
    w.onopen = () => { h.at = clock(); yolla(w, 'SUBSCRIBE', [...h.coin].map(defterKanal)); };
    w.onmessage = ev => { let d; try { d = JSON.parse(ev.data); } catch { return; } h.kopma = 0; h.at = clock(); if (d?.b && d?.a && d?.s) defterGeldi(d); };
    w.onerror = () => {}; w.onclose = () => { if (basladi && h.w === w) { h.w = null; yeniden(); } }; }
  function hatEkle() { const h = { w: null, coin: new Set(), at: clock(), kopma: 0 }; hatlar.push(h); hatBagla(h); return h; }
  function hatDenetle(now) { for (const h of hatlar) { if (!h.coin.size) h.at = now; else if (h.w && now - h.at > 25000) { const w = h.w; h.w = null; try { w.close(); } catch {} hatBagla(h); } } }
  function hatDagit(ek, cik) { for (const h of hatlar) { const c = cik.filter(s => h.coin.delete(s)); if (c.length) yolla(h.w, 'UNSUBSCRIBE', c.map(defterKanal)); }
    const yeni = new Map(); for (const s of ek) { let h = hatlar.filter(x => x.coin.size < HAT).sort((a, z) => a.coin.size - z.coin.size)[0] || hatEkle(); h.coin.add(s); yeni.set(h, [...(yeni.get(h) || []), s]); } for (const [h, l] of yeni) yolla(h.w, 'SUBSCRIBE', l.map(defterKanal)); }
  function aboneYenile() { const ist = new Set([...evren.keys(), ...lots.keys(), ...fitil.keys(), ...(beyin?.coinler() || [])]), ek = [...ist].filter(s => !abone.has(s)), cik = [...abone].filter(s => !ist.has(s)); abone = ist;
    if (ek.length) { yolla(mws, 'SUBSCRIBE', ek.flatMap(kanal)); for (const s of ek) { for (const dk of DK) mumYukle(s, dk); dakikaYukle(s); } } if (cik.length) { yolla(mws, 'UNSUBSCRIBE', cik.flatMap(kanal)); for (const s of cik) { dak.delete(s); profilCizim.delete(s); } }
    // defterin en iyi fiyatı yalnız girişe hazır ya da açık işlemi olan coinlerde (akış hafif kalsın)
    const p = new Set([...lots.keys(), ...fitil.keys(), ...[...tablo].filter(([, t]) => t.bekleyen.length).map(([k]) => k.split('|')[0])]), pe = [...p].filter(s => !pabone.has(s)), pc = [...pabone].filter(s => !p.has(s)); pabone = p;
    hatDagit(pe, pc); }
  function mumGeldi(s, k) { const dk = parseInt(k.i, 10), a = s + '|' + dk; if (!TF[dk] && !(PR && dk === 1)) return; const x = [+k.t, +k.o, +k.h, +k.l, +k.c, +k.q, +k.Q]; if (!(x[4] > 0)) return; if (dk === 1) { if (k.x) dakikaGeldi(s, x); return; }
    const p = px.get(s); if (!p || p.kaynak !== 'DEFTER' || clock() - p.at > 1500) fiyatGeldi(s, x[4], x[4], clock(), 'MUM');
    if (!k.x) { olusan.set(a, x); return; } const b = mum.get(a); if (!b?.length) return; const son = b[b.length - 1][0]; if (x[0] <= son) return; if (x[0] !== son + TF[dk]) { mumYukle(s, dk); return; }
    b.push(x); while (b.length > MUM[dk]) b.shift(); olusan.delete(a); mumKapandi(s, dk); }

  function yenidenTara(s, dk) { const a = s + '|' + dk, b = mum.get(a); if (!b || b.length < 40) return null; const A = atr(b), i = b.length - 1, t = ALFA ? P.tara(b, A, i, yonler(), TF[dk], cfg) : tara(b, A, i, yonler()); if (ALFA && cfg.duzen && cfg.duzen !== 'asil') { const d = P.duzenler.find(x => x.id === cfg.duzen), M = new Map(); t.bekleyen = t.bekleyen.map(f => { const g = { ...d.yap(f), asil: { bir: f.bir, hedefler: f.hedefler } }; M.set(f, g); return g; }); t.hepsi = t.hepsi.map(f => M.get(f) || f); } t.at = b[i][0] + TF[dk]; t.bekleyen = t.bekleyen.filter(f => !kullanilan.has(a + '|' + f.anahtar)); t.tepki = t.tepki.filter(f => !kullanilan.has(a + '|' + f.anahtar)); tablo.set(a, t); return t; }
  async function mumKapandi(s, dk, yukleme = false) { const a = s + '|' + dk, b = mum.get(a), son = b[b.length - 1], l = lots.get(s); if (beyin?.izleniyorMu(s)) beyinde(() => beyin.mumKapandi(s, dk, b, TF[dk]));
    if (l && !ALFA && l.dk === dk && l.neden !== 'FITIL' && son[0] + TF[dk] > l.girisAt && l.y * son[4] < l.y * sev(l.f, DUR)) { for (let d = 0; d < 60 && (l.isliyor || kilit.has(s)); d++) await new Promise(r => setTimeout(r, 50)); if (lots.get(s) === l) await kapat(l, '0,786 KAPANIŞ'); }
    if (l && !ALFA && l.dk === dk && l.neden !== 'FITIL' && lots.get(s) === l && ters.kat > 0 && son[0] >= l.girisAt && asiriTers(l, b)) await kapat(l, 'AŞIRI TERS HACİM');
    const t = yenidenTara(s, dk); if (!t) return; if (autoTimers) { aboneYenile(); if (t.bekleyen.some(f => yerinde(s, f, 2)) && !lots.has(s) && !fitil.get(s)?.emir && !fitil.get(s)?.mesgul && !girisEngeli()) hazirla(s).catch(() => {}); }
    if (yukleme && sunucu() - t.at > 20000) return; // eski mumdan giriş yok: tepki girişi yalnız mum yeni kapandıysa
    if (!lots.has(s) && !kilit.has(s) && evren.has(s) && t.tepki.length) await gir(s, dk, t.tepki[0], BOLGE.map((r, i) => i), 'TEPKI'); }
  // Ters yönde kapanan, hacmi işlemden önceki 20 mumun ortalamasının ters.kat katı ve alıcı/satıcı farkı da ters olan mum
  function asiriTers(l, b) { const x = b[b.length - 1], o = ort(b.slice(-21, -1).map(z => z[5])); return l.y * (x[4] - x[1]) < 0 && o > 0 && x[5] >= ters.kat * o && l.y * (2 * x[6] - x[5]) < 0; }
  const fiyat = s => { const p = px.get(s); return p && clock() - p.at <= 5000 ? p : null; };
  function fiyatGeldi(s, bid, ask, at = clock(), kaynak = 'DEFTER') { if (!(bid > 0 && ask > 0)) return null; px.set(s, { bid, ask, at, kaynak }); if (beyin?.izleniyorMu(s)) beyinde(() => beyin.fiyat(s, bid, ask, at)); const fe = fitil.size && fitil.has(s) ? fitilFiyat(s, bid, ask) : null, l = lots.get(s); if (l) return l.isliyor ? null : fiyatIsle(l);
    if (kilit.has(s)) return null; let en = null;
    // Alfa: dönüş mumu kapandıktan sonra fiyat giriş seviyesine geri gelince. İlk hedef ya da stop önce görülürse, süre dolarsa kurulum düşer.
    if (ALFA) { for (const dk of DK) { const t = tablo.get(s + '|' + dk); if (t?.bekleyen.length) for (const f of t.bekleyen.slice()) { const uc = f.y > 0 ? ask : bid, geri = f.y > 0 ? bid : ask, a0 = f.asil || f; if (f.y * geri >= f.y * a0.hedefler[0] || f.y * uc <= f.y * a0.bir || sunucu() >= f.bitis) { t.bekleyen.splice(t.bekleyen.indexOf(f), 1); t.hepsi = t.hepsi.filter(x => x !== f); } else if (f.y * uc <= f.y * f.giris) { profilNe(s, f, true); const ac = acilir(s, f); if (!en || (ac && !en.ac) || (ac === en.ac && f.oran > en.f.oran)) en = { f, dk, ac }; } } } if (en && !en.ac) { izleYaz(s, en.dk, en.f); return null; } return en ? gir(s, en.dk, en.f, [0], 'ALFA') : null; }
    for (const dk of DK) { const t = tablo.get(s + '|' + dk); if (!t?.bekleyen.length) continue;
      for (const f of t.bekleyen.slice()) { const uc = f.y > 0 ? ask : bid, geri = f.y > 0 ? bid : ask; if (f.y * geri > f.y * f.sifir) { t.bekleyen.splice(t.bekleyen.indexOf(f), 1); continue; } // yeni uç: çizim mum kapanınca yenilenir
        if (f.y * uc <= f.y * sev(f, BOLGE[0]) && (!en || f.boy > en.f.boy)) en = { f, dk, uc }; } }
    if (!en) return fe; const parca = BOLGE.map((r, i) => i).filter(i => en.f.y * en.uc <= en.f.y * sev(en.f, BOLGE[i])); return gir(s, en.dk, en.f, parca, 'BOLGE'); }

  // ---- emir ----
  async function hedgeMi(yas = 6e5) { const now = clock(), k = kip(); if (hedge.kip !== k || now - hedge.at > yas) hedge = { at: now, kip: k, v: (await call('GET', '/fapi/v1/positionSide/dual', {}))?.dualSidePosition === true }; return hedge.v; }
  // Kaldıraç ve bakım marjı önceden hazırlanır (giriş anında beklenmez). Zorunlu çıkış tasfiyeden önce gelir.
  const sonKal = ortakKaldirac || new Map(), braket = new Map(); // coine en son gönderilen kaldıraç (fitil emri değiştirir) ve borsanın kaldıraç basamakları
  const kaldirac = (s, k) => { sonKal.set(s, k); return call('POST', '/fapi/v1/leverage', { symbol: s, leverage: String(k) }); };
  async function basamak(s) { const r = await call('GET', '/fapi/v1/leverageBracket', { symbol: s }), sat = (Array.isArray(r) ? r.find(x => x.symbol === s) : r)?.brackets || []; if (sat.length) braket.set(s, { at: clock(), sat }); return sat; }
  // R2544.387: süren hazırlık varsa ikinci kez sorulmaz, onun cevabı beklenir; kaldıraç ile basamak aynı anda sorulur
  const ucus = new Map();
  function hazirla(s, yas = 18e5) { const k = kip() + '|' + s + '|' + cfg.leverage, h = hazir.get(k); if (h && clock() - h.at < yas && sonKal.get(s) === cfg.leverage) return Promise.resolve(h); if (!ucus.has(k)) ucus.set(k, hazirlaSor(s, k).finally(() => ucus.delete(k))); return ucus.get(k); }
  async function hazirlaSor(s, k) { if (komsuMesgul(s)) return { ok: false, reason: 'COIN_MESGUL' }; /* öbür strateji bu coinde: kaldıracına dokunma */ const f = sembol.get(s); if (!f?.tik || !f.adim) return { ok: false, reason: 'COIN_BILGISI_YOK' }; let y; const sorgu = basamak(s).catch(() => []);
    try { const a = await kaldirac(s, cfg.leverage); if (sayi(a?.leverage) !== cfg.leverage) y = { ok: false, reason: 'KALDIRAC_AYARLANAMADI', at: clock() }; } catch (e) { hata('kaldıraç ' + s, e); y = { ok: false, reason: 'KALDIRAC_AYARLANAMADI', at: clock() - 15e5 }; }
    if (!y) { let bakim = 0.025; try { const sat = await sorgu, n = cfg.marginQuote * cfg.leverage, d = sat.find(x => n >= +x.notionalFloor && n < +x.notionalCap) || sat[0]; if (sayi(d?.maintMarginRatio) > 0) bakim = sayi(d.maintMarginRatio); } catch {}
      const sinir = Math.min(SINIR, 1 / cfg.leverage - bakim - 0.005); y = sinir >= 0.01 ? { ok: true, f, sinir, bakim, kaldirac: cfg.leverage, at: clock() } : { ok: false, reason: 'TASFIYE_COK_YAKIN', at: clock() }; } hazir.set(k, y); return y; }
  const dolmadi = new Map(); // fiyat seviyeye dokunup kaçtı: emir gitti ama dolmadı (coin başına dakikada bir yazılır)
  const kesinRed = e => e?.requestSent === false || (Number(e?.status) >= 400 && Number(e?.status) < 500);
  // Emir gönder; cevap gelmezse aynı kimlikle sorup gerçek dolumu öğren (iki kez açma yok)
  async function emir(p, bekler = false) { try { return await call('POST', '/fapi/v1/order', { ...p, newOrderRespType: 'RESULT' }); } catch (e) { if (kesinRed(e)) throw e; let yok = 0;
      for (let d = 0; d < 6; d++) { await new Promise(r => setTimeout(r, 200 * (d + 1))); try { const q = await call('GET', '/fapi/v1/order', { symbol: p.symbol, origClientOrderId: p.newClientOrderId }); if (q && (bekler || ['FILLED', 'CANCELED', 'EXPIRED', 'EXPIRED_IN_MATCH', 'REJECTED'].includes(q.status))) return q; } catch (x) { if (Number(x?.body?.code) === -2013 && ++yok >= 3) throw e; } }
      e.belirsiz = true; throw e; } }
  const yon = (y, ac, hm) => ({ side: (y > 0) === ac ? 'BUY' : 'SELL', positionSide: hm ? (y > 0 ? 'LONG' : 'SHORT') : 'BOTH', ...(!ac && !hm ? { reduceOnly: 'true' } : {}) });
  // R2544.375: borsa IOC cevabında ortalama fiyatı yazmayabiliyor (24.12 GRIFFAIN: kart 0,008445, gerçek 0,0084333). Stop konduktan sonra emrin
  // gerçek dolumu sorulur; hiçbir emir bunu beklemez. satir = l.girisler ya da l.cikislar içindeki kayıt.
  async function gercekFiyat(l, satir, kimlik) { try { for (let d = 0; d < 3; d++) { const p = dolumFiyat(await call('GET', '/fapi/v1/order', { symbol: l.sym, origClientOrderId: kimlik })); if (p) { satir[1] = p; if (lots.get(l.sym) === l) kaydet(); return; } await new Promise(r => setTimeout(r, 400)); } } catch (e) { hata('dolum fiyatı ' + l.sym, e); } }
  const kisa = e => String(e?.body?.msg || e?.message || e).slice(0, 90);

  const girisYeri = (f, neden, i) => (neden === 'ALFA' ? f.giris : sev(f, neden === 'FITIL' ? FITIL.gir : BOLGE[i]));
  async function gir(s, dk, f, parca, neden) { const fe = fitil.get(s); if (fe && (fe.emir || fe.mesgul) && !lots.has(s) && !girisEngeli() && listede(s)) { fe.son = fe.son || 'YENI_ISLEM'; await fitilIs(s); if (fitil.has(s) || lots.has(s)) return { ok: false, reason: 'FITIL_CEKILIYOR' }; } // fitil emri başka kaldıraçla bekliyor: önce o çekilir
    const l0 = lots.get(s), yer = i => girisYeri(f, neden, i); if (!l0) { const ac = acilir(s, f), e = girisEngeli() || (ac && listede(s) ? null : izleNeden(s, f)), g = beyneSor(s, dk, f, parca, neden, e, !ac) || e; if (g) { if (neden === 'TEPKI' || !bekle.has(s + g) || clock() - bekle.get(s + g) > 6e4) { bekle.set(s + g, clock()); engelle(g, s); } return { ok: false, reason: g }; } if (kilit.has(s) || symbolBusy(s)) return engelle('COIN_MESGUL', s); if ((bekle.get(s) || 0) > clock()) return { ok: false, reason: 'BEKLE' }; }
    kilit.add(s); const t0 = clock();
    try { const h = l0 ? { ok: true, f: { enAz: 0, enAzDolar: 5, ...sembol.get(s), tik: l0.tik, adim: l0.adim }, sinir: l0.sinir } : await hazirla(s); if (!h.ok) { bekle.set(s, clock() + 6e4); return engelle(h.reason, s); } const p = fiyat(s); if (!p) return engelle('FIYAT_BAYAT', s); const y = f.y, uc = y > 0 ? p.ask : p.bid;
      // Bölge girişi seviyeden kötüye dolmaz (seviyede IOC); tepki girişi en çok %0,25 kayar
      const lim = neden === 'TEPKI' ? tikle(uc * (1 + y * 0.0025), h.f.tik, y > 0 ? 'ust' : 'alt') : tikle(yer(Math.max(...parca)), h.f.tik, y > 0 ? 'ust' : 'alt'), pay = (l0 ? l0.marj * l0.kaldirac : cfg.marginQuote * cfg.leverage) / (ALFA ? 1 : 3);
      const Q = parca.map(i => l0?.eksik?.[i] ?? (neden === 'TEPKI' ? pay / uc : pay / yer(i))), q = adimAlt(Q.reduce((a, x) => a + x, 0), h.f.adim); if (!(q >= h.f.enAz) || q * uc < h.f.enAzDolar) { bekle.set(s, clock() + 6e4); return engelle('MIKTAR_KUCUK', s); }
      if (!l0 && kip() === 'TEST') try { await topUp(cfg.marginQuote); } catch {}
      const hm = await hedgeMi(), id = l0?.id || crypto.randomBytes(6).toString('hex'), no = (l0?.girisNo || 0) + 1; let r;
      try { r = await emir({ symbol: s, ...yon(y, true, hm), type: 'LIMIT', timeInForce: 'IOC', quantity: metin(q), price: metin(lim), newClientOrderId: P.im + 'E' + id + 'n' + no }); }
      catch (e) { hata('giriş ' + s, e); bekle.set(s, clock() + (e.belirsiz ? 12e4 : 15e3)); journal('FIBO_HACIM_GIRIS_RED', s, { neden: kisa(e), belirsiz: !!e.belirsiz }); if (e.belirsiz) await sahipsizKontrol(s, y, f, dk, neden, id, h, hm); else if (Number(e?.body?.code) === -2019 && !l0) { const F = [...fitil.values()].filter(x => x.emir && !x.mesgul); if (F.length) { await Promise.all(F.map(async x => { x.mesgul = true; try { if (await fitilSil(x)) { x.neden = 'BAKIYE_AYRILDI'; x.bekle = clock() + 6e4; kaydetF(); } } finally { x.mesgul = false; } })); bekle.set(s, clock() + 200); } } // marj önce ilk işlemlere: bekleyen fitil emri yer açar, giriş hemen yeniden denenir
        return engelle(Number(e?.body?.code) === -2019 ? 'BAKIYE_YETMEDI' : 'BORSA_REDDETTI', s); }
      const al = sayi(r?.executedQty) || 0, ort1 = dolumFiyat(r) ?? uc; if (l0) l0.girisNo = no; if (!(al > 0)) { if (!(clock() - (dolmadi.get(s) || 0) < 6e4)) { dolmadi.set(s, clock()); engelle('DOLMADI', s); } if (!l0) beyinde(() => beyin.dolmadi(s, dk, f)); return { ok: false, reason: 'DOLMADI' }; }
      // R2544.384 (kullanıcı 25.12, GWEI 0,57 $): o fiyatta alıcı azsa emir yarım dolar; kalan miktar unutulmaz, fiyat aynı seviyedeyken tamamlanır
      const eksik = {}; let kal = al; if (neden !== 'TEPKI') parca.forEach((i, n) => { const v = Math.min(kal, Q[n]), e = adimAlt(Q[n] - v, h.f.adim); kal -= v; if (e > 0 && e * uc > h.f.enAzDolar * 1.1) eksik[i] = e; });
      return await doldu({ s, dk, f, parca, eksik, neden, id, no, al, fi: ort1, h, hm, t0, emirNo: r?.orderId ?? null, sor: dolumFiyat(r) === null ? P.im + 'E' + id + 'n' + no : null }); }
    catch (e) { hata('giriş ' + s, e); return engelle('GIRIS_HATASI', s); } finally { kilit.delete(s); } }
  async function doldu({ s, dk, f, parca, eksik = {}, neden, id, no, al, fi, h, hm, t0, emirNo = null, sor = null, basAt = t0 + fark - 1000, marj = cfg.marginQuote, kaldirac = cfg.leverage }) { let l = lots.get(s); const now = clock();
    if (!l) { l = { id, sym: s, mode: kip(), y: f.y, side: f.y > 0 ? 'LONG' : 'SHORT', dk, neden, f: ALFA ? (({ durum, bitis, ...x }) => x)(f) : { y: f.y, bir: f.bir, sifir: f.sifir, boy: f.boy, t1: f.t1, t0: f.t0 }, hacim: f.hacim || null, tepki: f.tepki || null, marj, kaldirac, hedge: hm, tik: h.f.tik, adim: h.f.adim, sinir: h.sinir, dolu: [], miktar: 0, toplam: 0, ort: 0, pay: null, hi: 0, stop: null, stopId: null, stopNo: 0, girisNo: no, cikisNo: 0, girisAt: now, basAt, girisler: [], cikislar: [], enIyi: 0, enKotu: 0, durum: 'ACIK' }; lots.set(s, l);
      kullanilan.set(s + '|' + dk + '|' + f.anahtar, now); for (const d of DK) { const t = tablo.get(s + '|' + d); if (t) t.bekleyen = []; } yaz(dosya.biten, [...kullanilan].filter(x => now - x[1] < 3 * GUN)); if (neden !== 'FITIL') beyinde(() => beyin.gercekGiris(s, dk, f, id)); }
    l.ort = (l.ort * l.miktar + fi * al) / (l.miktar + al); l.miktar = yuv(l.miktar + al, 10); l.toplam = yuv(l.toplam + al, 10); l.dolu = [...new Set([...l.dolu, ...parca])]; l.eksik = { ...l.eksik }; for (const i of parca) delete l.eksik[i]; Object.assign(l.eksik, eksik); const satir = [now, fi, al, emirNo]; l.girisler.push(satir); kaydet();
    const st = await stopKoy(l, stopYeri(l)); not('GIRIS', s, { fiyat: fi, miktar: al, side: l.side, dk, tur: neden }); journal('FIBO_HACIM_GIRIS', s, { id: l.id, mode: l.mode, side: l.side, dk, neden, fiyat: fi, miktar: al, parca, bir: f.bir, sifir: f.sifir, stop: l.stop, hacim: f.hacim || null, emirMs: now - t0, ms: clock() - t0 }); if (sor) gercekFiyat(l, satir, sor);
    if (!st.ok) { await kapat(l, 'STOP KONAMADI'); return { ok: false, reason: 'STOP_KONAMADI', orderPlaced: true }; } if (autoTimers) aboneYenile(); return { ok: true, id: l.id, ort: l.ort }; }
  // Cevabı hiç öğrenilemeyen giriş: borsada pozisyon oluştuysa sahiplen ve stopunu koy
  async function sahipsizKontrol(s, y, f, dk, neden, id, h, hm) { try { const R = await call('GET', '/fapi/v3/positionRisk', { symbol: s }), r = (Array.isArray(R) ? R : []).find(x => x.symbol === s && y * (sayi(x.positionAmt) || 0) > 0); if (r && !lots.has(s)) await doldu({ s, dk, f, parca: [0], neden, id, no: 1, al: Math.abs(sayi(r.positionAmt)), fi: sayi(r.entryPrice), h, hm, t0: clock() }); } catch (e) { hata('sahipsiz ' + s, e); } }

  // ---- yönetim ----
  function stopYeri(l) { const y = l.y, sert = l.ort * (1 - y * l.sinir), k = ALFA ? (l.hi >= 1 && !l.f.durSabit ? l.ort : l.f.bir) : l.neden === 'FITIL' ? sev(l.f, FITIL.dur) : l.hi >= 4 ? sev(l.f, -0.236) : l.hi === 3 ? l.f.sifir : l.hi === 2 ? l.ort : l.f.bir; return y * sert > y * k ? sert : k; }
  // R2544.386: stop emri borsaya konana kadar (29.12 ALGO: 2,8 sn) l.stop boştur; o arada konacak yer geçerlidir. Boş değer SHORT'ta "aşıldı", LONG'da "aşılmadı" sayılıyordu.
  const stopYer = l => l.stop ?? stopYeri(l);
  async function stopKoy(l, yer) { const tetik = tikle(yer, l.tik, l.y > 0 ? 'alt' : 'ust'), eski = l.stopId, creds = credentials(); let r = null;
    for (let d = 0; d < 2; d++) { l.stopNo++; r = await transport.placeRunnerStop({ symbol: l.sym, side: l.side, hedgeMode: l.hedge, quantity: l.miktar, triggerPrice: tetik, clientAlgoId: P.im + 'S' + l.id + 'n' + l.stopNo, credentials: creds }).catch(e => ({ ok: false, reason: String(e?.message || e) })); if (r?.ok) break; }
    if (!r?.ok) { hata('stop ' + l.sym, r?.reason); l.stopHata = String(r?.reason || '').slice(0, 90); kaydet(); return { ok: false, reason: r?.reason }; }
    l.stop = tetik; l.stopId = r.algoId; l.stopMiktar = l.miktar; l.stopHata = null; kaydet(); if (eski !== null && eski !== undefined) await transport.cancelAlgoOrder({ algoId: eski, credentials: creds }).catch(() => null);
    if (lots.get(l.sym) !== l) await transport.cancelAlgoOrder({ algoId: r.algoId, credentials: creds }).catch(() => null); /* stop konurken işlem kapandıysa emir sahipsiz kalmaz */ return { ok: true }; }
  async function fiyatIsle(l) { const p = fiyat(l.sym); if (!p || l.kapaniyor || l.mode !== kip()) return null; const y = l.y, cik = y > 0 ? p.bid : p.ask, gir1 = y > 0 ? p.ask : p.bid; l.son = cik; const o = y * (cik / l.ort - 1); l.enIyi = Math.max(l.enIyi, o); l.enKotu = Math.min(l.enKotu, o);
    if (l.isliyor) return null; l.isliyor = true;
    try { if (y * cik <= y * stopYer(l)) { l.stopAlti = l.stopAlti || clock(); if (clock() - l.stopAlti > 2500) return await kapat(l, stopAdi(l)); return null; } l.stopAlti = null; // borsadaki stop çalışır; 2,5 sn içinde çalışmadıysa piyasa emriyle kapat
      if ((l.neden === 'BOLGE' || (l.neden !== 'TEPKI' && l.eksik?.[0] > 0)) && l.hi === 0 && (l.dolu.length < 3 || Object.keys(l.eksik || {}).length) && !(l.girisBekle > clock()) && armed()) { const pr = (l.neden === 'BOLGE' ? [0, 1, 2] : [0]).filter(i => (!l.dolu.includes(i) || l.eksik?.[i] > 0) && y * gir1 <= y * girisYeri(l.f, l.neden, i)); if (pr.length) { const r = await gir(l.sym, l.dk, l.f, pr, l.neden); if (!r?.ok) l.girisBekle = clock() + (['DOLMADI', 'FIYAT_BAYAT'].includes(r?.reason) ? 300 : 15000); else if (Object.keys(l.eksik || {}).length) l.girisBekle = clock() + 500; return r; } }
      while (l.hi < SAY && !l.kapaniyor) { const gecti = y * cik >= y * hedefKonum(l); if (l.tp) { if (!(gecti || y * gir1 >= y * l.tp.fiyat) || l.tpSor > clock()) break; l.tpSor = clock() + 400; if (!(await hedefSor(l)).tam) break; } else if (!gecti || tpIs.has(l.id) || !(await hedefAl(l))) break; } } catch (e) { hata('yönetim ' + l.sym, e); } finally { l.isliyor = false; } return null; }
  // R2544.377 (kullanıcı 24.12): sıradaki hedefin emri stopla birlikte BORSADA bekler. Fiyat bir an değip dönse de, bilgisayar ya da internet kesilse de dolar.
  // Yalnız azaltır, yalnız bekler (GTX). Binance'te pozisyonun tamamı kadar olan stop ve piyasa çıkışı bekleyen hedef emrinden önce gelir. Emir konamazsa hedef eskisi gibi anında (IOC) alınır.
  const tpIs = new Map(), yetim = new Map(); let yetimAt = 0; // işlem başına tek sıra: aynı anda iki hedef işi yürümez
  const sirala = (l, fn) => { const p = (tpIs.get(l.id) || Promise.resolve()).then(fn), q = p.catch(() => {}); tpIs.set(l.id, q); q.then(() => { if (tpIs.get(l.id) === q) tpIs.delete(l.id); }); return p; };
  const SAY = ALFA ? P.hedefSay : HEDEF.length, hedefYeri = (l, h = l.hi) => (ALFA ? h + 1 : l.neden === 'FITIL' ? FITIL.hedef : HEDEF[h]), hedefKonum = (l, h = l.hi) => (ALFA ? l.f.hedefler[h] : sev(l.f, hedefYeri(l, h))), hedefFiyat = l => tikle(hedefKonum(l), l.tik, l.y > 0 ? 'alt' : 'ust');
  function hedefMiktar(l) { if (l.neden === 'FITIL' || l.f.tek) return l.miktar; const h = l.hi; if (h === 0 || l.pay === null) { const satilan = h === 0 ? l.cikislar.reduce((a, c) => a + c[2], 0) : 0; l.pay = payHesap(l.miktar, satilan, l.adim, SAY); if (h === 0 && l.hedefKalan !== undefined) l.hedefKalan = Math.max(l.adim, yuv(l.pay - satilan, 10)); } return l.hedefKalan ?? (h === SAY - 1 ? l.miktar : Math.min(l.pay, l.miktar)); }
  // Borsadaki hedef emrinin son hâlini deftere geçir (yalnız yeni dolan kısım). tam = hedefin payı bitti
  function hedefIsle(l, r) { const t = l.tp; if (!t || !r) return { deg: false, tam: false }; if (t.emirNo === null && r.orderId != null) t.emirNo = r.orderId; const al = sayi(r.executedQty) || 0, yeni = yuv(al - t.alinan, 10), deg = yeni > l.adim * 0.001, kalan = yuv(t.miktar - al, 10), tam = al > 0 && (r.status === 'FILLED' || kalan < l.adim * 0.999);
    if (deg) { const fi = dolumFiyat(r) ?? t.fiyat, x = l.cikislar.find(c => c[4] != null && c[4] === t.emirNo); t.alinan = al; l.degAt = clock(); l.miktar = Math.max(0, yuv(l.miktar - yeni, 10)); if (x) { x[1] = fi; x[2] = al; } else l.cikislar.push([clock(), fi, al, 'hedef ' + hedefYeri(l, t.hedef), t.emirNo]); l.hedefKalan = kalan; }
    if (!['NEW', 'PARTIALLY_FILLED'].includes(r.status)) { l.tp = null; if (!tam) l.tpBekle = clock() + 2000; }
    if (tam) { const fi = dolumFiyat(r) ?? t.fiyat; l.tp = null; l.hedefKalan = undefined; l.hi = Math.max(l.hi, t.hedef + 1); l.tpBekle = 0; not('HEDEF', l.sym, { hedef: hedefYeri(l, t.hedef), fiyat: fi, miktar: al }); journal('FIBO_HACIM_HEDEF', l.sym, { id: l.id, mode: l.mode, hedef: hedefYeri(l, t.hedef), fiyat: fi, miktar: al, kalan: l.miktar, bekleyen: true }); }
    if (deg || !l.tp) kaydet(); return { deg, tam }; }
  async function hedefSonra(l) { if (l.kapaniyor) return false; if (l.miktar < l.adim * 0.999) { await bitir(l, 'SON HEDEF'); return false; } const s = await stopKoy(l, stopYeri(l)); if (!s.ok) { await kapat(l, 'STOP TAŞINAMADI'); return false; } return true; }
  const hedefOku = l => call('GET', '/fapi/v1/order', { symbol: l.sym, origClientOrderId: l.tp.kimlik });
  async function hedefSor(l) { const r = await sirala(l, async () => { if (!l.tp) return null; try { return hedefIsle(l, await hedefOku(l)); } catch (e) { if (Number(e?.body?.code) !== -2013) hata('hedef sorgusu ' + l.sym, e); else if (l.tp && clock() - l.tp.at > 5000) { l.tp = null; kaydet(); } return null; } }); return { deg: r?.deg === true, tam: r?.tam === true && await hedefSonra(l) }; }
  // İptal; iptalden önce dolan kısım da deftere geçer. true = borsada hedef emri kalmadı. (sirala içinde çağrılır)
  async function hedefSil(l) { const s = { tam: false, deg: false }, ekle = r => { const x = hedefIsle(l, r); s.tam = s.tam || x.tam; s.deg = s.deg || x.deg; };
    for (let d = 0; d < 3 && l.tp; d++) { try { ekle(await call('DELETE', '/fapi/v1/order', { symbol: l.sym, origClientOrderId: l.tp.kimlik })); } catch (e) { if (Number(e?.body?.code) === -2011) try { ekle(await hedefOku(l)); if (l.tp) await new Promise(r => setTimeout(r, 150)); } catch (x) { if (Number(x?.body?.code) === -2013) l.tp = null; } else await new Promise(r => setTimeout(r, 200)); } } return { ...s, ok: !l.tp }; }
  async function hedefKoy(l) { if (l.kapaniyor || l.isliyor || l.hi >= SAY || kilit.has(l.sym) || tpIs.has(l.id) || l.stopId === null || l.stopHata || !(l.miktar >= l.adim * 0.999) || l.tpBekle > clock()) return; const ayni = () => l.tp && l.tp.hedef === l.hi && l.tp.fiyat === hedefFiyat(l) && Math.abs(l.tp.miktar - l.tp.alinan - hedefMiktar(l)) < l.adim * 0.5; if (ayni()) return;
    const r = await sirala(l, async () => { if (l.tp) { const s = await hedefSil(l); if (!s.ok || s.tam) return s; } if (l.kapaniyor || lots.get(l.sym) !== l || l.mode !== kip()) return null; const q = hedefMiktar(l), fiy = hedefFiyat(l), kimlik = P.im + 'H' + l.id + 'n' + (++l.cikisNo); l.tp = { hedef: l.hi, fiyat: fiy, miktar: q, alinan: 0, kimlik, emirNo: null, at: clock() }; kaydet(); // önce kayıt: program tam bu anda kapansa da emir sahipsiz kalmaz
      try { const c = await emir({ symbol: l.sym, ...yon(l.y, false, l.hedge), type: 'LIMIT', timeInForce: 'GTX', quantity: metin(q), price: metin(fiy), newClientOrderId: kimlik }, true), s = hedefIsle(l, c); if (l.tp) { l.tpRed = 0; kaydet(); } return s; }
      catch (e) { if (e.belirsiz) return null; l.tp = null; l.tpRed = (l.tpRed || 0) + 1; const gecti = Number(e?.body?.code) === -5022; l.tpBekle = clock() + (gecti ? 1000 : Math.min(60000, 2000 * 2 ** (l.tpRed - 1))); if (!gecti) hata('hedef emri ' + l.sym, e); kaydet(); return null; } });
    if (r?.tam && !l.isliyor) { l.isliyor = true; try { await hedefSonra(l); } finally { l.isliyor = false; } } }
  async function hedefAl(l) { const h = l.hi, lim = hedefFiyat(l), kalan = hedefMiktar(l); if (l.hedefBekle > clock()) return false; const no = ++l.cikisNo; let r;
    try { r = await emir({ symbol: l.sym, ...yon(l.y, false, l.hedge), type: 'LIMIT', timeInForce: 'IOC', quantity: metin(kalan), price: metin(lim), newClientOrderId: P.im + 'H' + l.id + 'n' + l.cikisNo }); } catch (e) { hata('hedef ' + l.sym, e); l.hedefBekle = clock() + 1000; posAt = 0; return false; }
    const al = sayi(r?.executedQty) || 0; if (!(al > 0)) { l.hedefBekle = clock() + 150; return false; } const gf = dolumFiyat(r), fi = gf ?? lim, satir = [clock(), fi, al, 'hedef ' + hedefYeri(l, h), r?.orderId ?? null], sor = () => { if (gf === null) gercekFiyat(l, satir, P.im + 'H' + l.id + 'n' + no); }; l.miktar = yuv(l.miktar - al, 10); l.degAt = clock(); l.cikislar.push(satir); const kl = yuv(kalan - al, 10);
    if (kl >= l.adim * 0.999 && l.miktar >= l.adim * 0.999) { l.hedefKalan = kl; kaydet(); sor(); return false; } l.hedefKalan = undefined; l.hi++; not('HEDEF', l.sym, { hedef: hedefYeri(l, h), fiyat: fi, miktar: al }); journal('FIBO_HACIM_HEDEF', l.sym, { id: l.id, mode: l.mode, hedef: hedefYeri(l, h), fiyat: fi, miktar: al, kalan: l.miktar });
    if (l.miktar < l.adim * 0.999) { await bitir(l, 'SON HEDEF'); return false; } const s = await stopKoy(l, stopYeri(l)); sor(); if (!s.ok) { await kapat(l, 'STOP TAŞINAMADI'); return false; } return true; }
  const stopAdi = l => (ALFA && l.hi >= 1 && !l.f.durSabit ? 'GİRİŞ STOPU' : ALFA && Math.abs(stopYer(l) - l.f.bir) <= l.tik * 1.5 ? 'STOP' : l.neden === 'FITIL' && Math.abs(stopYer(l) - sev(l.f, FITIL.dur)) <= l.tik * 1.5 ? 'FİTİL STOPU' : l.hi >= 2 ? 'KÂR STOPU' : Math.abs(stopYer(l) - l.f.bir) <= l.tik * 1.5 ? '1 NOKTASI' : '%' + yuv(l.sinir * 100, 1).toString().replace('.', ',') + ' SINIRI');
  async function kapat(l, neden) { if (l.kapaniyor) return { ok: false, reason: 'KAPANIYOR' }; l.kapaniyor = true; l.cikisNo++;
    try { const r = await emir({ symbol: l.sym, ...yon(l.y, false, l.hedge), type: 'MARKET', quantity: metin(l.miktar), newClientOrderId: P.im + 'X' + l.id + 'n' + l.cikisNo }); const al = sayi(r?.executedQty) || 0; if (al > 0) { l.cikislar.push([clock(), dolumFiyat(r) ?? l.son, al, neden, r?.orderId ?? null]); l.miktar = yuv(l.miktar - al, 10); } if (l.tp || tpIs.has(l.id)) await sirala(l, () => hedefSil(l)); if (l.miktar >= l.adim * 0.999) { l.kapaniyor = false; kaydet(); return { ok: false, reason: 'KISMI' }; } }
    catch (e) { if (Number(e?.body?.code) === -2022 && await borsadaki(l) > l.adim * 0.5) { await sirala(l, () => hedefSil(l)); l.kapaniyor = false; l.kapanisIstegi = neden; kaydet(); hata('kapanış reddi ' + l.sym, e); return { ok: false, reason: 'KAPANIS_REDDI' }; } if (Number(e?.body?.code) !== -2022) { hata('kapanış ' + l.sym, e); l.kapaniyor = false; l.kapanisIstegi = neden; kaydet(); return { ok: false, reason: kisa(e) }; } neden = stopAdi(l); } // -2022: pozisyon zaten yok (borsadaki stop çalıştı)
    return bitir(l, neden); }
  const borsadaki = async l => { try { const R = await call('GET', '/fapi/v3/positionRisk', { symbol: l.sym }); return (Array.isArray(R) ? R : []).filter(r => r.symbol === l.sym && (!l.hedge || r.positionSide === l.side)).reduce((a, r) => a + (sayi(r.positionAmt) || 0), 0) * l.y; } catch { return 0; } };
  async function bitir(l, neden) { l.kapaniyor = true; if (neden === 'BORSA' && l.hi >= SAY) neden = 'SON HEDEF'; if (l.tp || tpIs.has(l.id)) { await sirala(l, () => hedefSil(l)); if (l.tp) yetim.set(l.tp.kimlik, l.sym); } if (l.stopId !== null) await transport.cancelAlgoOrder({ algoId: l.stopId, credentials: credentials() }).catch(() => null); let brut = 0, ucret = 0, fon = 0, okundu = false; const son = [];
    for (let d = 0; d < 3 && !okundu; d++) try { const T = await call('GET', '/fapi/v1/userTrades', { symbol: l.sym, startTime: String(Math.floor(l.basAt ?? l.girisAt - 3000)), limit: '500' }); brut = ucret = 0; son.length = 0; let gm = 0, cm = 0, bekle1 = l.neden === 'FITIL' && l.girisler[0]?.[3] != null; const E = new Map(); for (const t of Array.isArray(T) ? T : []) { if (+t.time < (l.basAt ?? l.girisAt - 3000)) continue; if (bekle1 && String(t.orderId) !== String(l.girisler[0][3])) continue; bekle1 = false; /* fitil işleminin dökümü kendi giriş emrinden başlar: az önce kapanan ilk işlem sayılmaz */ brut += sayi(t.realizedPnl) || 0; ucret += sayi(t.commission) || 0; if (t.orderId != null) { const e = E.get(String(t.orderId)) || [0, 0]; e[0] += +t.price * +t.qty; e[1] += +t.qty; E.set(String(t.orderId), e); } if ((t.side === 'BUY') === (l.y > 0)) gm += +t.qty; else { cm += +t.qty; son.push([+t.time, +t.price, +t.qty]); } } okundu = cm >= gm * 0.999 && gm > 0; for (const [L, n] of [[l.girisler, 3], [l.cikislar, 4]]) for (const x of L) { const e = x[n] == null ? null : E.get(String(x[n])); if (e?.[1] > 0) x[1] = yuv(e[0] / e[1], 12); } /* kayıttaki fiyatlar gerçek dolum */ if (!okundu) await new Promise(r => setTimeout(r, 400)); } catch (e) { hata('işlem dökümü', e); }
    try { const I = await call('GET', '/fapi/v1/income', { symbol: l.sym, incomeType: 'FUNDING_FEE', startTime: String(Math.floor(l.girisAt)), limit: '100' }); for (const x of Array.isArray(I) ? I : []) fon += sayi(x.income) || 0; } catch {}
    const s = son[son.length - 1], bizim = l.cikislar[l.cikislar.length - 1]; if (s && (!bizim || s[0] - bizim[0] > 1500 || neden === 'BORSA')) { if (neden === 'BORSA') neden = l.y * s[1] <= l.y * stopYer(l) * (1 + l.y * 0.004) ? stopAdi(l) : 'ELLE KAPANDI'; const top = son.filter(x => x[0] >= s[0] - 500); if (l.miktar > 0) l.cikislar.push([s[0], s[1], yuv(top.reduce((a, x) => a + x[2], 0), 10), neden]); }
    return yazKapanis(l, neden, brut, ucret, fon, okundu); }
  function yazKapanis(l, neden, brut, ucret, fon, okundu) { const net = brut - ucret + fon, r = { id: l.id, mode: l.mode, sym: l.sym, side: l.side, y: l.y, dk: l.dk, tur: l.neden, girisAt: l.girisAt, cikisAt: clock(), ort: l.ort, toplam: l.toplam, dolu: l.dolu.length, marj: l.marj, kaldirac: l.kaldirac, hedef: l.hi, neden, brut: yuv(brut), ucret: yuv(ucret), fonlama: yuv(fon), net: yuv(net), okundu, enIyi: yuv(l.enIyi), enKotu: yuv(l.enKotu), stop: l.stop, f: l.f, hacim: l.hacim, tepki: l.tepki, girisler: l.girisler, cikislar: l.cikislar };
    lots.delete(l.sym); kaydet(); kapali.push(r); try { fs.appendFileSync(path.join(dir, 'kapanan-' + new Date(r.cikisAt).toISOString().slice(0, 10) + '.jsonl'), JSON.stringify(r) + '\n'); } catch (e) { hata('kayıt', e); } not('KAPANDI', l.sym, { neden, net: r.net }); journal('FIBO_HACIM_KAPANDI', l.sym, r); if (l.neden !== 'FITIL') beyinde(() => beyin.gercekKapandi(r)); fitilKur(l, neden); if (typeof onLesson === 'function') try { onLesson(r); } catch (e) { hata('ders', e); } for (const dk of DK) if (mum.has(l.sym + '|' + dk)) yenidenTara(l.sym, dk); return { ok: true, ...r }; }
  // ---- R2544.382 fitil emri ----
  const kaydetF = () => yaz(dosya.fitil, [...fitil.values()].map(({ mesgul, ...e }) => e)), bekleMs = ms => new Promise(r => setTimeout(r, ms));
  function fitilKur(l, neden) { if (!cfg.fitil || l.neden === 'FITIL' || l.mode !== kip() || l.hi >= 2 || !FITIL_SONRA.test(neden) || fitil.get(l.sym)?.emir) return;
    fitil.set(l.sym, { id: crypto.randomBytes(6).toString('hex'), once: l.id, sym: l.sym, mode: l.mode, dk: l.dk, f: { ...l.f }, hacim: l.hacim || null, at: clock(), bitis: l.girisAt + GUN, no: 0, emir: null, son: null, neden: null, bekle: 0 }); kaydetF(); if (autoTimers) { aboneYenile(); setImmediate(() => fitilIs(l.sym)); } }
  // Fiyat her değiştiğinde: emrin yerine gelindiyse borsaya hemen sorulur; 0 noktasına inildiyse emir çekilir
  function fitilFiyat(s, bid, ask) { const e = fitil.get(s), y = e.f.y, uc = y > 0 ? ask : bid, geri = y > 0 ? bid : ask; if (!e.son && y * geri >= y * e.f.sifir) e.son = 'SIFIRA_INDI'; else if (!e.son && !e.emir && y * uc <= y * sev(e.f, FITIL.dur)) e.son = 'STOP_YERI_GECILDI';
    return !e.mesgul && (e.son || (e.emir && (y * uc <= y * e.emir.fiyat || y * geri < y * e.emir.fiyat))) ? fitilIs(s, true) : null; }
  // Boşta fitil marjı kadar bakiye yoksa emir konmaz. İlk işlemin marjı yetmezse bekleyen fitil emri yer açar (gir)
  function fitilBakiye(e) { if (kip() === 'TEST') return true; let b = null; try { b = balance(); } catch {} const w = b?.ok && b.kip === kip() ? sayi(b.wallet) : null; if (w === null) return true;
    const bos = w - [...lots.values()].filter(l => l.mode === kip()).reduce((a, l) => a + l.marj, 0) - [...fitil.values()].filter(x => x !== e && x.emir).reduce((a, x) => a + x.emir.marj, 0); return bos >= cfg.marginQuote * FITIL.marj; }
  async function fitilOku(e) { try { return await call('GET', '/fapi/v1/order', { symbol: e.sym, origClientOrderId: e.emir.kimlik }); } catch (x) { if (Number(x?.body?.code) === -2013) return clock() - e.emir.at > 5000 ? { status: 'YOK', executedQty: '0' } : null; hata('fitil sorgusu ' + e.sym, x); return null; } }
  // Borsadaki emrin son hâli. true = doldu ve işlem açıldı
  async function fitilIsle(e, r) { if (!r || !e.emir) return false; if (e.emir.emirNo === null && r.orderId != null) e.emir.emirNo = r.orderId;
    if ((sayi(r.executedQty) || 0) > 0) { if (r.status === 'PARTIALLY_FILLED') { try { r = await call('DELETE', '/fapi/v1/order', { symbol: e.sym, origClientOrderId: e.emir.kimlik }); } catch { r = await fitilOku(e) || r; } if (r.status === 'PARTIALLY_FILLED') yetim.set(e.emir.kimlik, e.sym); } await fitilDoldu(e, r); return true; }
    if (!['NEW', 'PARTIALLY_FILLED'].includes(r.status)) { e.emir = null; kaydetF(); } return false; }
  async function fitilDoldu(e, r) { const s = e.sym, m = e.emir, t0 = clock(), fi = dolumFiyat(r), bas = Math.min(...[m.basAt, sayi(r.time), sayi(r.updateTime)].filter(v => v > 0)); for (let d = 0; d < 100 && kilit.has(s); d++) await bekleMs(50);
    if (lots.has(s)) { posAt = 0; fitil.delete(s); kaydetF(); journal('FIBO_HACIM_FITIL', s, { olay: 'BIRLESTI', id: e.id, miktar: r.executedQty }); return; } // aynı anda yeni işlem açıldıysa pozisyon tektir: denetim miktarı ve stopu 2-3 sn içinde büyütür
    kilit.add(s); try { await doldu({ s, dk: e.dk, f: { ...e.f, hacim: e.hacim, anahtar: 'FITIL|' + e.id }, parca: [0], eksik: (k => k * m.fiyat > 5.5 ? { 0: k } : {})(adimAlt(m.miktar - sayi(r.executedQty), m.adim)), neden: 'FITIL', id: e.id, no: 0, al: sayi(r.executedQty), fi: fi ?? m.fiyat, h: { f: { tik: m.tik, adim: m.adim }, sinir: m.sinir }, hm: m.hm, t0, emirNo: m.emirNo, sor: fi === null ? m.kimlik : null, basAt: (Number.isFinite(bas) ? bas : m.at + fark) - 50, marj: m.marj, kaldirac: m.kaldirac }); } finally { kilit.delete(s); fitil.delete(s); kaydetF(); } }
  async function fitilSil(e) { for (let d = 0; d < 3 && e.emir; d++) { let r = null; try { r = await call('DELETE', '/fapi/v1/order', { symbol: e.sym, origClientOrderId: e.emir.kimlik }); } catch (x) { if (Number(x?.body?.code) === -2011) r = await fitilOku(e); else hata('fitil iptali ' + e.sym, x); } if (await fitilIsle(e, r)) return false; if (e.emir) await bekleMs(150); } return !e.emir; }
  const fitilUygun = (e, sat) => fitilKaldirac(sat, cfg.marginQuote * FITIL.marj, Math.abs(sev(e.f, FITIL.dur) / sev(e.f, FITIL.gir) - 1), cfg.leverage);
  async function fitilHazirla(e) { const s = e.sym, f = sembol.get(s); if (!f?.tik || !f.adim) return { ok: false, reason: 'COIN_BILGISI_YOK' }; let u = null; const b = braket.get(s);
    try { u = fitilUygun(e, b && clock() - b.at < 36e5 ? b.sat : await basamak(s)); if (u && u.kaldirac > cfg.leverage && sayi((await kaldirac(s, u.kaldirac))?.leverage) === u.kaldirac) return { ok: true, f, ...u }; } catch (x) { hata('fitil kaldıracı ' + s, x); } return hazirla(s); } // yüksek kaldıraç alınamazsa işlemlerin kaldıracıyla konur
  async function fitilKoy(e) { const s = e.sym, y = e.f.y, h = await fitilHazirla(e); if (!h.ok) { e.neden = h.reason; e.bekle = clock() + 6e4; return; } const fiy = tikle(sev(e.f, FITIL.gir), h.f.tik, y > 0 ? 'alt' : 'ust'), marj = cfg.marginQuote * FITIL.marj, q = adimAlt(marj * h.kaldirac / fiy, h.f.adim); if (!(q >= h.f.enAz) || q * fiy < h.f.enAzDolar) { e.son = 'MIKTAR_KUCUK'; return; }
    if (kip() === 'TEST') try { await topUp(cfg.marginQuote); } catch {} const hm = await hedgeMi(); if (e.son || e.mode !== kip() || girisEngeli() || !listede(s) || lots.has(s) || kilit.has(s)) return; // beklerken durum değiştiyse konmaz
    { const p = px.get(s), uc = p && (y > 0 ? p.ask : p.bid); if (uc > 0 && y * uc <= y * sev(e.f, FITIL.dur)) { e.son = 'STOP_YERI_GECILDI'; return; } } // R2544.383: fiyat stop yerini zaten geçtiyse emir hemen dolup hemen kapanırdı
    const ilk = e.no === 0, kimlik = P.im + 'F' + e.id + 'n' + (++e.no), bitis = Math.floor((sunucu() + FITIL.omur) / 1000) * 1000; e.emir = { kimlik, emirNo: null, fiyat: fiy, miktar: q, at: clock(), sorAt: clock(), basAt: null, bitis, marj, kaldirac: h.kaldirac, imza: cfg.marginQuote + 'x' + cfg.leverage, tik: h.f.tik, adim: h.f.adim, sinir: h.sinir, hm }; kaydetF(); // önce kayıt: program tam bu anda kapansa da emir sahipsiz kalmaz
    try { const r = await emir({ symbol: s, ...yon(y, true, hm), type: 'LIMIT', timeInForce: 'GTD', goodTillDate: String(bitis), quantity: metin(q), price: metin(fiy), newClientOrderId: kimlik }, true); e.emir.basAt = sayi(r?.updateTime); e.red = 0; kaydetF(); if (ilk) { not('FITIL', s, { fiyat: fiy }); journal('FIBO_HACIM_FITIL', s, { olay: 'KONDU', id: e.id, once: e.once, mode: e.mode, dk: e.dk, fiyat: fiy, miktar: q, marj, kaldirac: h.kaldirac, stop: sev(e.f, FITIL.dur), hedef: sev(e.f, FITIL.hedef), kapanistanMs: clock() - e.at }); } await fitilIsle(e, r); }
    catch (x) { if (x.belirsiz) return; /* cevap gelmedi: 3 sn'de bir sorulur */ e.emir = null; e.red = (e.red || 0) + 1; e.neden = Number(x?.body?.code) === -2019 ? 'BAKIYE_YETMEDI' : 'BORSA_REDDETTI'; e.bekle = clock() + Math.min(6e5, 15e3 * 2 ** (e.red - 1)); hata('fitil emri ' + s, x); kaydetF(); } }
  async function fitilIs(s, sor = false) { const e = fitil.get(s); if (!e || e.mesgul) return; e.mesgul = true;
    try { const now = clock(); if (e.emir && now >= (e.sorAt || 0) && (sor || now - e.emir.sorAt >= 3000)) { e.sorAt = now + 250; e.emir.sorAt = now; if (await fitilIsle(e, await fitilOku(e))) return; }
      const son = e.son || (lots.has(s) ? 'YENI_ISLEM' : !cfg.fitil ? 'KAPALI' : now >= e.bitis ? 'SURE' : e.mode !== kip() ? 'MOD' : null), dur = son || girisEngeli() || (listede(s) ? null : 'LISTEDE_DEGIL') || (kilit.has(s) || symbolBusy(s) ? 'COIN_MESGUL' : null) || (e.emir || fitilBakiye(e) ? null : 'BAKIYE_AYRILDI');
      if (dur || now >= e.bekle) e.neden = dur; if (e.emir && (dur || e.emir.bitis - sunucu() < FITIL.yenile || e.emir.imza !== cfg.marginQuote + 'x' + cfg.leverage)) { if (!(await fitilSil(e))) return; if (dur) e.bekle = clock() + 3000; }
      if (son) { fitil.delete(s); kaydetF(); if (e.no) not('FITIL_BITTI', s, { neden: son }); journal('FIBO_HACIM_FITIL', s, { olay: 'BITTI', id: e.id, neden: son }); return; } if (!dur && !e.emir && clock() >= e.bekle) await fitilKoy(e); }
    catch (x) { hata('fitil emri ' + s, x); e.bekle = clock() + 5000; } finally { e.mesgul = false; } }
  const fitilTur = () => Promise.all([...fitil.keys()].map(s => fitilIs(s)));
  const fitilBilgi = e => { const g = e.emir?.fiyat ?? sev(e.f, FITIL.gir), h = sev(e.f, FITIL.hedef), d = sev(e.f, FITIL.dur), kal = e.emir?.kaldirac ?? fitilUygun(e, braket.get(e.sym)?.sat)?.kaldirac ?? cfg.leverage, marj = e.emir?.marj ?? cfg.marginQuote * FITIL.marj, b = e.emir ? e.emir.miktar * g : marj * kal, k = fi => yuv(b * (e.f.y * (fi / g - 1) - UCRET * (1 + fi / g)), 2); return { sym: e.sym, dk: e.dk, y: e.f.y, fiyat: g, hedef: h, stop: d, boyut: yuv(b, 0), marj: yuv(marj, 2), kaldirac: kal, hedefUsd: k(h), stopUsd: k(d), borsada: !!e.emir, neden: e.emir ? null : e.neden, bitis: e.bitis }; };
  // 0,5 sn'de bir: bekleyen kapanış, borsadaki gerçek miktar (stop çalıştı mı), eksik stop
  async function yonet() { if (yonetiyor || !lots.size) return; yonetiyor = true;
    try { const now = clock(), k = kip(); for (const l of [...lots.values()]) { if (l.mode === 'TEST' && k === 'LIVE') { yazKapanis(l, 'TEST KAPANDI', l.y * ((l.son || l.ort) - l.ort) * l.miktar, 0, 0, false); continue; } if (l.mode !== k || l.kapaniyor) continue; if (l.kapanisIstegi) { const n = l.kapanisIstegi; delete l.kapanisIstegi; await kapat(l, n); } }
      const ac = [...lots.values()].filter(l => l.mode === k);
      // akış susarsa açık işlemin fiyatı 2 sn'de bir borsadan sorulur; hedefler ve stop yedeği akışa bağlı kalmaz
      if (now - sorAt >= 2000) for (const l of ac) if (!fiyat(l.sym)) { sorAt = now; fetchImpl(F + '/fapi/v1/ticker/bookTicker?symbol=' + l.sym, { signal: AbortSignal.timeout(3000) }).then(r => r.json()).then(b => fiyatGeldi(l.sym, +b.bidPrice, +b.askPrice, clock(), 'SORGU')).catch(e => hata('fiyat sorgusu', e)); }
      if (ac.length && now - posAt >= 2000) { posAt = now; const R = await call('GET', '/fapi/v3/positionRisk', {}); if (Array.isArray(R)) for (const l of ac) { if (!lots.has(l.sym) || l.kapaniyor || l.isliyor || kilit.has(l.sym) || tpIs.has(l.id) || clock() - (l.degAt || 0) < 1500 || clock() - Math.max(l.girisAt, l.girisler[l.girisler.length - 1][0]) < 3000) continue; const Z = R.filter(r => r.symbol === l.sym && (!l.hedge || r.positionSide === l.side)), m = Z.reduce((a, r) => a + (sayi(r.positionAmt) || 0), 0) * l.y, ge = sayi(Z.find(r => sayi(r.positionAmt))?.entryPrice);
        if (m > 0 && ge > 0 && Math.abs(ge / l.ort - 1) < 0.03 && Math.abs(ge / l.ort - 1) > 1e-9) { l.ort = ge; if (l.girisler.length === 1) l.girisler[0][1] = ge; kaydet(); } // gerçek ortalama giriş borsadan
        if (l.tp && Math.abs(m - l.miktar) > l.adim * 0.5) { l.isliyor = true; let h; try { h = await hedefSor(l); } finally { l.isliyor = false; } if (h.deg || !lots.has(l.sym) || l.kapaniyor) continue; } // miktar değiştiyse önce hedef emri mi doldu diye bakılır
        if (!(m > l.adim * 0.5)) { await bitir(l, 'BORSA'); continue; } if (Math.abs(m - l.miktar) > l.adim * 0.5) { l.miktar = yuv(m, 10); l.hedefKalan = undefined; kaydet(); } if (l.stopId === null || l.stopHata || Math.abs((l.stopMiktar || 0) - l.miktar) > l.adim * 0.5) { const s = await stopKoy(l, stopYeri(l)); if (!s.ok) await kapat(l, 'STOP KONAMADI'); } } }
      const koy = Promise.all(ac.filter(l => lots.get(l.sym) === l).map(l => hedefKoy(l).catch(e => hata('hedef emri ' + l.sym, e)))); if (!autoTimers) await koy; // canlıda denetim bunu beklemez
    } catch (e) { hata('denetim', e); } finally { yonetiyor = false; } }
  // Kapanan işlemden iptal edilemeden kalan hedef emri: 5 sn'de bir yeniden iptal edilir
  async function yetimSil() { for (const [kimlik, s] of [...yetim]) try { await call('DELETE', '/fapi/v1/order', { symbol: s, origClientOrderId: kimlik }); yetim.delete(kimlik); } catch (e) { if ([-2011, -2013].includes(Number(e?.body?.code))) yetim.delete(kimlik); else hata('hedef iptali ' + s, e); } }
  // R2544.374/378: hazırlık süresi dolmadan yenilenir, giriş kaldıraç sorgusu beklemez (24.12 22:05: O ve BIRB girişi 0,8 sn bekledi).
  // R2544.387: Alfa kurulumu mum kapanışında doğar ve birkaç saniyede tetiklenir (29.12: dört girişte 1,0-1,6 sn; RIVER'da emir geç kaldı, dolmadı).
  // Bu yüzden Alfa'da kuruluma bir adım kalan coin de önceden hazırlanır; girişi bekleyenler sırada öne geçer. Başka işlemi olan coine dokunulmaz.
  const yakin = x => (ALFA ? x.durum !== 'HIZLI' : x.durum === 'BOLGEDE'); let hazirlaniyor = false;
  async function onHazirlik() { if (hazirlaniyor || girisEngeli()) return; hazirlaniyor = true; try { const bek = new Set(), yak = new Set(); for (const [a, t] of tablo) { const s = a.split('|')[0]; if (t.bekleyen.some(f => yerinde(s, f, 2))) bek.add(s); else if ((ALFA || listede(s)) && t.hepsi.some(x => yakin(x) && yerinde(s, x, 2))) yak.add(s); }
    for (const s of new Set([...bek, ...yak])) { if (ALFA && (lots.has(s) || symbolBusy(s))) continue; const h = await hazirla(s, 12e5); if (!h.ok && bek.has(s)) not('HAZIRLIK', s, { neden: h.reason }); } } finally { hazirlaniyor = false; } }
  async function tur() { try { const now = clock(); if (yetim.size && now - yetimAt > 5000) { yetimAt = now; yetimSil(); } denetle().catch(() => {}); if (credentialsReady(credentials()) && now - saatAt > 3e5 && typeof transport._syncServerTime === 'function') { saatAt = now; transport._syncServerTime().catch(e => hata('saat', e)); } if (now - evrenAt > 60e3) { evrenAt = now; await sembolOku(); evrenIsle(now); aboneYenile(); dakikaBak(); if (credentialsReady(credentials())) hedgeMi(3e5).catch(e => hata('hesap tipi', e)); onHazirlik().catch(e => hata('ön hazırlık', e)); }
      if (beyin && autoTimers) for (const [a, t] of tablo) { const s = a.split('|')[0]; if ((t.bekleyen.length || t.hepsi.some(x => x.durum === 'BOLGEDE')) && beyin.ekGerek(s)) { beyin.ekHazirla(s); break; } } // saniyede en çok bir coin
      for (const s of abone) for (const dk of DK) { const b = mum.get(s + '|' + dk), son = b?.[b.length - 1]?.[0]; if (!b || sunucu() >= son + 2 * TF[dk] + 2500) if (Math.floor(now / 1000) % 5 === 0) mumYukle(s, dk); }
      if (mws && now - mAt > 25000 && abone.size) { const w = mws; mws = null; try { w.close(); } catch {} baglan(); } hatDenetle(now); } catch (e) { hata('tur', e); } }
  async function start() { if (basladi) return; basladi = true; if (!autoTimers) return; zamanlar.push(setInterval(yonet, 500), setInterval(tur, 1000), setInterval(fitilTur, 500)); for (const z of zamanlar) z.unref?.();
    aboneYenile(); baglan(); if (!hatlar.length) hatEkle(); // önce akış: açık işlemin yönetimi coin listesini beklemez
    try { await sembolOku(); if (!ALFA && (evrenBas === null || clock() - evrenBas < GUN * 0.98)) await evrenDoldur(); else evrenDolu = true; } catch (e) { hata('evren', e); } evrenAt = 0; log(P.log + ' basladi: ' + evren.size + ' coin'); }
  function stop() { basladi = false; for (const z of zamanlar) clearInterval(z); zamanlar = []; for (const w of [mws, ...hatlar.map(h => h.w)]) try { w?.close(); } catch {} mws = null; hatlar.length = 0; pabone = new Set(); }

  // ---- ekran ----
  const karne = (m, sec = () => true) => { const L = kapali.filter(x => x.mode === m && sec(x)), a = L.map(x => x.net || 0).sort((x, z) => x - z), t = a.reduce((x, z) => x + z, 0); return { n: a.length, kazanan: a.filter(x => x > 0).length, net: yuv(t, 2), ortanca: a.length ? yuv(a[a.length >> 1], 2) : null, enIyiHaric: a.length > 1 ? yuv(t - a[a.length - 1], 2) : null, ucret: yuv(L.reduce((x, z) => x + (z.ucret || 0), 0), 2) }; };
  const bugun = m => { const g = new Date(clock()).setHours(0, 0, 0, 0), L = kapali.filter(x => x.mode === m && x.cikisAt >= g); return { n: L.length, kazanan: L.filter(x => x.net > 0).length, net: yuv(L.reduce((a, x) => a + (x.net || 0), 0), 2) }; }; // R2544.380: bilgisayarın saatiyle bugün
  const anlik = l => { const g = l.cikislar.reduce((a, c) => a + l.y * (c[1] - l.ort) * c[2], 0), p = l.son || l.ort; return { id: l.id, sym: l.sym, mode: l.mode, side: l.side, dk: l.dk, tur: l.neden, girisAt: l.girisAt, ort: l.ort, son: p, stop: l.stop, stopBorsada: l.stopId !== null && !l.stopHata, hedefBorsada: !!l.tp && l.tp.hedef === l.hi, hedefEmir: l.tp ? l.tp.fiyat : null, miktar: l.miktar, toplam: l.toplam, parca: l.dolu.length, hedef: l.hi, sonraki: l.hi < SAY ? hedefKonum(l) : null, hedefler: ALFA ? l.f.hedefler : (l.neden === 'FITIL' ? [FITIL.hedef] : HEDEF).map(r => sev(l.f, r)), ...(ALFA ? { kurulum: l.f.tur, giris: l.f.giris } : {}), marj: l.marj, kaldirac: l.kaldirac, alinan: yuv(g, 2), acik: yuv(l.y * (p - l.ort) * l.miktar, 2), kz: yuv(g + l.y * (p - l.ort) * l.miktar, 2), pct: yuv(l.y * (p / l.ort - 1) * 100, 2) }; };
  function secim(s, dk) { const t = tablo.get(s + '|' + dk); if (!t?.hepsi.length) return null; const kap = f => (ALFA && f.y > 0 && !cfg.long ? 1 : 0); return t.hepsi.slice().sort((a, z) => kap(a) - kap(z) || SIRA[a.durum] - SIRA[z.durum] || (ALFA ? (PR ? acilir(s, z) - acilir(s, a) : 0) : z.boy - a.boy))[0]; }
  const sonFiyat = s => { const p = px.get(s); if (p) return (p.bid + p.ask) / 2; const o = olusan.get(s + '|5'), b = mum.get(s + '|5'); return o?.[4] ?? b?.[b.length - 1]?.[4] ?? null; };
  function satirlar() { const top = new Map(sira6.map((x, i) => [x.s, [i + 1, x.g]])); return [...evren.keys()].map(s => ({ sym: s, sira: top.get(s)?.[0] ?? null, artis: yuv(top.get(s)?.[1], 1), fiyat: sonFiyat(s), acik: lots.has(s), dk: DK.map(d => { const f = secim(s, d), p = sonFiyat(s); if (!f) return { dk: d, durum: mum.has(s + '|' + d) ? 'CIZIM_YOK' : 'YUKLENIYOR' }; if (ALFA) return { dk: d, durum: f.durum, y: f.y, tur: f.tur, giris: f.giris ?? null, izle: f.durum === 'GIRIS' && !acilir(s, f) ? izleNeden(s, f) : null, uzak: p && f.giris ? yuv(f.y * (p / f.giris - 1) * 100, 2) : null }; return { dk: d, durum: f.durum, y: f.y, yuzde: p ? yuv(f.y * (f.sifir - p) / f.boy, 3) : null, bacakKat: yuv(f.hacim.bacakKat, 2), cekKat: yuv(f.hacim.cekKat, 2) }; }) }))
    .sort((a, z) => (z.acik - a.acik) || ((z.sira !== null) - (a.sira !== null)) || Math.min(...a.dk.map(d => SIRA[d.durum] ?? 9)) - Math.min(...z.dk.map(d => SIRA[d.durum] ?? 9)) || (a.sira ?? 99) - (z.sira ?? 99)); }
  const beyinDurum = () => { try { return beyin?.durum(cfg.topSayi) ?? null; } catch (e) { hata('beyin', e); return null; } };
  function status() { let hesap = null; try { hesap = balance(); } catch {} return { ok: true, version: P.surum, ...(ALFA ? { kurulumlar: P.adlar, karneKurulum: Object.fromEntries(['TEST', 'LIVE'].map(m => [m, Object.fromEntries(P.kurulum.map(k => [k, karne(m, x => x.f?.tur === k)]))])), bekleyenler: [...tablo].flatMap(([a, t]) => { const [s, d] = a.split('|'); return lots.has(s) ? [] : t.bekleyen.filter(f => acilir(s, f)).map(f => ({ sym: s, dk: +d, tur: f.tur, y: f.y, giris: f.giris, stop: f.bir, hedefler: f.hedefler, oran: yuv(f.oran, 1), bitis: f.bitis, ...(PR ? { pu: profilNe(s, f)?.uzak ?? null } : {}) })); }), izlenenSay: [...tablo].reduce((n, [a, t]) => { const s = a.split('|')[0]; return n + (lots.has(s) || !siraNo(s) ? 0 : t.bekleyen.filter(f => !acilir(s, f)).length); }, 0), ...(PR ? { profilVeri: { coin: abone.size, hazir: [...abone].filter(dakikaTaze).length } } : {}) } : {}), mode: kip(), armed: armed() === true, config: cfg, engel: girisEngeli(), hesap, evrenHazir: evrenDolu, coinler: satirlar(), acik: [...lots.values()].map(anlik), kapanan: kapali.slice(-40).reverse(), karne: { TEST: karne('TEST'), LIVE: karne('LIVE') }, karneFitil: { TEST: karne('TEST', x => x.tur === 'FITIL'), LIVE: karne('LIVE', x => x.tur === 'FITIL') }, fitilEmirleri: [...fitil.values()].map(fitilBilgi), bugun: { TEST: bugun('TEST'), LIVE: bugun('LIVE') }, seri: kapali.filter(x => x.mode === 'LIVE').slice(-200).map(x => [x.cikisAt, x.net || 0]), canliZarar: yuv(zarar(), 2), denetim: { ...denetim }, saatFarki: Math.round(-fark), olaylar: sonIslem.slice(0, 15), engelSay: { ...engelSay }, akis: { mum: mAt ? clock() - mAt : null, fiyat: pabone.size ? clock() - Math.max(...hatlar.map(h => h.at)) : null, coin: abone.size, fiyatCoin: pabone.size, hat: hatlar.length, gecikme: { ...gecikme } }, beyin: beyinDurum(), sonHata }; }
  // Grafik: mumlar (oluşan mum dahil), geçerli çizim, hacim ölçüleri, işlem. id verilirse kapanan işlemin kendi çizimi.
  // R2544.381 (kullanıcı 25.12: "5 dakikalıkta işlem açınca 15 dakika grafikte fiboyu göstermiyor"): işlemin ya da öbür dakikanın çizimi iki grafikte de görünür; hacim ölçüleri çizimin kendi dakikasından.
  const mumlari = a => { const b = mum.get(a) || [], ol = olusan.get(a); return ol && b.length && ol[0] > b[b.length - 1][0] ? [...b, ol] : b.slice(); };
  // Alfa grafiği: mumlar, kurulumun parçaları (zamanlarıyla), giriş/stop/hedef ve dolarları. Ekran mumları bu zamanlara göre işaretler ve adım adım anlatır.
  function grafikAlfa(s, dk, id) { const a = s + '|' + dk, b = mum.get(a); if (!b?.length) return { ok: false, reason: 'MUM_YOK', sym: s, dk }; const tum = mumlari(a), l = lots.get(s), k = id ? kapali.find(x => x.id === id) : null, isl = k || l || null, kd = isl ? isl.dk : secim(s, dk) || !secim(s, 20 - dk) ? dk : 20 - dk, f = isl ? { ...isl.f, durum: k ? 'KAPANDI' : 'ISLEMDE' } : secim(s, kd) || null;
    let bas = Math.max(0, tum.length - 90); if (f) { const i = tum.findIndex(x => x[0] + TF[dk] > f.bas); bas = Math.max(0, Math.min((i < 0 ? 0 : i) - 14, tum.length - 70)); }
    return { ok: true, sym: s, dk, at: Math.round(sunucu()), kapanir: (Math.floor(sunucu() / TF[dk]) + 1) * TF[dk], fiyat: sonFiyat(s), mumlar: tum.slice(bas), cizim: f ? { ...f, dk: kd, ad: P.adlar[f.tur], izle: isl || (f.durum === 'GIRIS' ? acilir(s, f) : yerinde(s, f)) ? null : izleNeden(s, f), ...(PR ? { profil: f.profil || (isl ? null : profilNe(s, f)) } : {}) } : null, ...(PR ? { profil: k ? null : profilGrafik(s), yakin: PR.yakin } : {}), islem: isl ? { side: isl.side, ort: isl.ort, stop: isl.stop, hedef: isl.hi ?? isl.hedef, girisAt: isl.girisAt, cikisAt: k ? k.cikisAt : null, neden: k ? k.neden : null, girisler: isl.girisler, cikislar: isl.cikislar, acik: !k } : null, acik: l && !k ? anlik(l) : null,
      dolar: f?.hedefler ? P.dolar({ f, marj: isl ? isl.marj : cfg.marginQuote, kaldirac: isl ? isl.kaldirac : cfg.leverage, lot: isl ? { ...isl, hi: isl.hi ?? isl.hedef, miktar: k ? 0 : isl.miktar } : null }) : null, olusan: tum.length > b.length }; }
  function grafik(s, dk, id = null) { s = String(s || '').toUpperCase(); dk = dk === 15 || dk === '15' ? 15 : 5; if (ALFA) return grafikAlfa(s, dk, id); const a = s + '|' + dk, b = mum.get(a); if (!b?.length) return { ok: false, reason: 'MUM_YOK', sym: s, dk }; const ol = olusan.get(a), tum = mumlari(a), l = lots.get(s), k = id ? kapali.find(x => x.id === id) : null, isl = k || l || null, kd = isl ? isl.dk : secim(s, dk) || !secim(s, 20 - dk) ? dk : 20 - dk;
    const f = isl ? { ...isl.f, durum: k ? 'KAPANDI' : 'ISLEMDE' } : secim(s, kd); let c = null, bas = Math.max(0, tum.length - 110);
    if (f) { const K = kd === dk ? tum : mumlari(s + '|' + kd), kn = (mum.get(s + '|' + kd) || []).length, i = K.length - 1, yer = (t, bir) => { let e = -1; tum.forEach((x, n) => { if (x[0] + TF[dk] <= t || x[0] >= t + TF[kd]) return; const u = z => ((f.y > 0) === bir ? -z[3] : z[2]); if (e < 0 || u(x) > u(tum[e])) e = n; }); return Math.max(0, e); }, p1 = yer(f.t1, true), q1 = yer(f.t0, false);
      let p = K.findIndex(x => x[0] === f.t1), q = K.findIndex(x => x[0] === f.t0); if (p < 0) p = 0; if (q < 0) q = 0; bas = Math.max(0, Math.min(p1 - 24, tum.length - 60)); const e = Math.max(q, isl ? K.findIndex(x => x[0] + TF[kd] > isl.girisAt) - 1 : K.length > kn ? i - 1 : i), h = hacimOlc(K, { p, q }, e); // karar gibi: yalnız kapanan mumlar
      c = { dk: kd, y: f.y, bir: f.bir, sifir: f.sifir, boy: f.boy, t1: tum[p1][0], t0: tum[q1][0], durum: f.durum, hacim: { cekMum: e - q, simdi: !isl && K.length > kn ? K[i][5] : null, once: h.once, bacak: h.bacak, cek: h.cek, bacakKat: yuv(h.bacakKat, 2), cekKat: yuv(h.cekKat, 2), bacakOk: h.bacak > h.once, cekOk: h.cek < h.bacak }, tepki: f.tepki || null, seviye: [1, 0.786, 0.65, 0.618, 0.5, 0.382, 0.236, 0, -0.236, -0.5, -0.618, -1].map(r => [r, sev(f, r)]), giris: BOLGE.map(r => sev(f, r)), hedef: HEDEF.map(r => sev(f, r)) }; }
    return { ok: true, sym: s, dk, at: Math.round(sunucu()), kapanir: (Math.floor(sunucu() / TF[dk]) + 1) * TF[dk], fiyat: sonFiyat(s), mumlar: tum.slice(bas), fitil: fitiller(mumlari(s + '|15')), fitilEmri: !id && fitil.has(s) ? fitilBilgi(fitil.get(s)) : null, cizim: c, islem: isl ? { side: isl.side, tur: isl.tur || isl.neden, ort: isl.ort, stop: isl.stop, hedef: isl.hi ?? isl.hedef, girisler: isl.girisler, cikislar: isl.cikislar, acik: !k } : null, acik: l && !k ? anlik(l) : null, dolar: f ? dolarHesap({ f, marj: isl ? isl.marj : cfg.marginQuote, kaldirac: isl ? isl.kaldirac : cfg.leverage, adim: isl?.adim || sembol.get(s)?.adim || 0, sinir: hazir.get(kip() + '|' + s + '|' + cfg.leverage)?.sinir || Math.min(SINIR, 1 / cfg.leverage - 0.03), lot: isl ? { ...isl, hi: isl.hi ?? isl.hedef, miktar: k ? 0 : isl.miktar } : null }) : null, olusan: !!ol }; }
  // R2544.387: sanal borsa fiyatı buradan okur (defterin canlı en iyi alış/satışı); 3 sn'den eskiyse ya da mumdan geldiyse vermez
  const defterFiyat = s => { const p = px.get(String(s || '').toUpperCase()); return p && p.kaynak === 'DEFTER' && clock() - p.at <= 3000 ? { bid: p.bid, ask: p.ask, at: p.at } : null; };
  return { start, stop, status, grafik, defterFiyat, readConfig: () => cfg, setConfig, tekMi, bekleyenEmir: () => [...fitil.values()].some(e => e.emir), girisEngeli, lotOf: s => lots.get(String(s || '').toUpperCase()) || null, hasOpen: s => { s = String(s || '').toUpperCase(); return lots.has(s) || kilit.has(s) || !!fitil.get(s)?.emir; }, kapatId: async id => { const l = [...lots.values()].find(x => x.id === id); return l ? kapat(l, 'SEN KAPATTIN') : { ok: false, reason: 'ISLEM_YOK' }; },
    _test: { dak, dakikaYukle, dakikaGeldi, dakikaBak, profilNe, abone: () => abone, fitil, fitilTur, fitilIs, beyin, tur, yetim, yetimSil, sembolOku, mumKarsilastir, saatOku, sunucu, mumYukle, denetim, ters, lots, mum, olusan, tablo, evren, sembol, kapali, fiyatGeldi, defterGeldi, px, aboneYenile, hatlar, hatDenetle, mumKapandi, mumGeldi, yonet, yenidenTara, hazirla, onHazirlik, evrenIsle, evrenDoldur, stopYeri } };
}
// R2544.374 (kullanıcı 24.12: "eski taramaları durdur"): FİBO + HACİM tek strateji iken öbür motorların arka plan taraması durur,
// "Diğer stratejiler" açılınca aynı motorlar yeniden başlar. Açık ya da bekleyen işlemi olan motor işi bitene kadar çalışır;
// açık işlemi okunamayan motor da durdurulmaz.
function createHatDuraklatici({ tekMi, motorlar, log = () => {}, her = 5000 }) {
  const durum = new Map(); let zaman = null;
  function kontrol() {
    const tek = tekMi() === true;
    for (const m of motorlar) {
      let acik = true; try { acik = m.acik() !== false; } catch {}
      const calissin = !tek || acik, once = durum.get(m.ad); if (once === calissin) continue;
      try { if (calissin) m.basla(); else if (once === true) m.dur(); durum.set(m.ad, calissin); log('ESKI MOTOR ' + m.ad + (calissin ? ' calisiyor' : ' duruyor (yalniz Fibo + hacim)')); }
      catch (e) { log('ESKI MOTOR ' + m.ad + ' HATA ' + String(e?.message || e).slice(0, 100)); }
    }
    return Object.fromEntries(durum);
  }
  return { kontrol, durum: () => Object.fromEntries(durum), start() { kontrol(); if (!zaman) { zaman = setInterval(kontrol, her); zaman.unref?.(); } }, stop() { if (zaman) clearInterval(zaman); zaman = null; } };
}
module.exports = { UCRET, createFiboHacim, createHatDuraklatici, readConfig, ayarDuzelt, FIBO_VERSION, VARSAYILAN, atr, cizimler, sev, hacimOlc, tepkiMumu, tara, fitiller, dolarHesap, fitilKaldirac, HEDEF, BOLGE, DUR, FITIL };
