'use strict';
// R2544.369 KIRILIM KONTROLÜ (kullanıcı 23.12: "doğru hesaplayamaz isen market maker tokat manyağı yapar bizi").
// Son 60 dakikanın tepesi/dibi delinince stoplar ve kırılım emirleri aynı anda patlar. Delinmede GİRİLMEZ: 15 saniye gerçek işlemler tartılır.
//  BIRAKTI = giren para fiyatı en az beklendiği kadar itti: karşıda duran yok → kırılım YÖNÜNDE.
//  EMIYOR  = para girdi, fiyat gitmedi: karşıdan veriliyor (bilinen adı: emilim) → TERS yönde.
// Beklenen itiş coinin kendisinden: son 2 saatte 1.000 $ net piyasa alışı fiyatı kaç bps oynattı (bilinen adı: Kyle katsayısı).
// Kural 23.12 13:22'de donduruldu. Bu dosya emir vermez: yalnız işlem akışını okur, karar üretir ve karneyi tutar.
const KIRILIM = Object.freeze({ surum: 'R2544.369', seviyeDk: 60, itkiDk: 120, tartMs: 15000, enAzItisBps: 5, emiyorOran: 0.3, biraktiOran: 0.7, araMs: 600000, tutMs: 300000, stopPct: 0.006, ucretPct: 0.1, enAzHacim: 15e6,
  cikis: 'TARTI', pencereMs: 15000, enCokTutMs: 1800000, cikisGecikmeMs: 300, sinyalTazeMs: 3000, enCokMum: 140, tohumMum: 125, enCokCoin: 120, dilim: 60, keep: 400, paralel: 6, araBekleMs: 300, sessizMs: 20000, url: 'wss://fstream.binance.com/market/ws' });
const say = v => typeof v === 'number' && Number.isFinite(v), yuv = (v, n = 2) => say(v) ? Math.round(v * 10 ** n) / 10 ** n : null;

// 1.000 $ net alışın itişi (bps). Sıfırdan geçen doğru; mum = { o, c, v: toplam $, tb: alıcı $ }.
function itki(mumlar) { let xy = 0, xx = 0; for (const b of mumlar) { if (!(b.o > 0)) continue; const x = (2 * b.tb - b.v) / 1000, y = (b.c / b.o - 1) * 1e4; xy += x * y; xx += x * x; } return xx > 0 ? xy / xx : 0; }
// 15 saniyelik tartının kararı. para: kırılım yönündeki net $, olan: o yöndeki bps.
function tart({ para, olan, itkiBps }) {
  if (!say(para) || !say(olan) || !(itkiBps > 0)) return { karar: null, beklenen: null }; const beklenen = itkiBps * para / 1000; if (!(para > 0)) return { karar: null, beklenen };
  if (beklenen >= KIRILIM.enAzItisBps && olan < KIRILIM.emiyorOran * beklenen) return { karar: 'EMIYOR', beklenen };
  if (olan >= KIRILIM.enAzItisBps && olan >= KIRILIM.biraktiOran * beklenen) return { karar: 'BIRAKTI', beklenen }; return { karar: null, beklenen };
}
const ozet = L => { const v = L.map(k => k.net).filter(say).sort((a, b) => a - b), n = v.length; if (!n) return { n: 0, ortPct: null, ortancaPct: null, arti: 0, enIyiCoinHaricPct: null };
  const T = v.reduce((a, b) => a + b, 0), C = {}; for (const k of L) if (say(k.net)) C[k.sym] = (C[k.sym] || 0) + k.net; const iyi = Object.entries(C).sort((a, b) => b[1] - a[1])[0][0], r = L.filter(k => say(k.net) && k.sym !== iyi);
  return { n, ortPct: yuv(T / n, 3), ortancaPct: yuv(n % 2 ? v[n >> 1] : (v[n / 2 - 1] + v[n / 2]) / 2, 3), arti: v.filter(x => x > 0).length, enIyiCoin: iyi, enIyiCoinHaricPct: r.length ? yuv(r.reduce((a, k) => a + k.net, 0) / r.length, 3) : null }; };

// ÇIKIŞLAR. Girişteki tartı işlem açıkken de her 15 saniyede bir sürer; stop (%0,6) hepsinde aynıdır.
//  SABIT = 5 dakikada kapanır (23.12 13:22'de donan ilk hâl).
//  UZAT  = 5. dakikada ücretten sonra kârda değilse kapanır; kârdaysa sürer: maliyetin (giriş + ücret) altına inerse, tartı bozulursa ya da 30 dakika dolarsa kapanır.
//  TARTI = UZAT ile aynı, ama tartı bozulursa ilk 5 dakikada da kapanır.
// Tartı bozuldu: EMILDI = bizim yöne para giriyor, fiyat gitmiyor; KARSI_ITIS = para ters yöne giriyor ve fiyatı itiyor.
const YOLLAR = Object.freeze(['SABIT', 'UZAT', 'TARTI']);
function nabiz({ para, olan, itkiBps }) { return tart({ para, olan, itkiBps }).karar === 'EMIYOR' ? 'EMILDI' : tart({ para: -para, olan: -olan, itkiBps }).karar === 'BIRAKTI' ? 'KARSI_ITIS' : null; }
// Açık işlemin çıkış nedeni; null = tut. netPct: ücret düşülmüş anlık sonuç, bozuk: son 15 saniyelik tartının sonucu.
function cikisNedeni(yol, { sureMs, netPct, bozuk, uzadi }) {
  if (yol === 'SABIT') return sureMs > KIRILIM.tutMs ? 'SURE' : null; if (yol === 'TARTI' && bozuk) return bozuk; if (sureMs <= KIRILIM.tutMs) return null;
  if (sureMs > KIRILIM.enCokTutMs) return 'SURE'; if (!(netPct > 0)) return uzadi ? 'MALIYET' : 'SURE'; return bozuk || null;
}
// Kararlar sırayla gelir, aynı anda en çok lot kadar işlem açık durur: robotun gerçekte alabileceği işlemler.
function sirali(L, yol, lot) { const S = L.map(k => ({ sym: k.sym, at: k.gt, y: k.yol?.[yol] })).filter(k => say(k.at) && say(k.y?.net)).sort((a, b) => a.at - b.at); let A = []; const G = []; for (const k of S) { A = A.filter(e => e.t > k.at); if (A.length >= lot || A.some(e => e.sym === k.sym)) continue; A.push({ sym: k.sym, t: k.y.t }); G.push({ sym: k.sym, net: k.y.net }); } return { ...ozet(G), toplamPct: yuv(G.reduce((a, k) => a + k.net, 0), 2) }; }

function createKirilim({ clock = () => Date.now(), fetchImpl = null, WebSocketImpl = globalThis.WebSocket, onSinyal = null, onDelindi = null, bekle = ms => new Promise(r => { const t = setTimeout(r, ms); t.unref?.(); }) } = {}) {
  const coinler = new Map(), sayac = { islem: 0, delinme: 0, birakti: 0, emiyor: 0, hata: 0, kopma: 0 }; let karne = [], kirli = false, dur = false, soketler = [], hata = null, tohumda = false, listeBekle = 0;
  const seviye = c => { const w = c.b.slice(-1 - KIRILIM.seviyeDk, -1); if (w.length < KIRILIM.seviyeDk) { c.H = Infinity; c.L = 0; return; } c.H = Math.max(...w.map(z => z.h)); c.L = Math.min(...w.map(z => z.l)); c.k = itki(c.b.slice(0, -1).slice(-KIRILIM.itkiDk)); };
  const tasinan = new Map(); // yayın yenilenirken açık işlemlerin tartısı kaybolmaz; ilk işlemden yeni pencere başlar
  // mumlar: borsanın 1 dk mumları, sonuncusu açık.
  function tohumla(sym, mumlar) { const b = mumlar.map(k => ({ t: Number(k[0]), o: +k[1], h: +k[2], l: +k[3], c: +k[4], v: +k[7], tb: +k[10] })).filter(x => x.t > 0 && x.c > 0); if (!b.length) return false; const c = { b, H: Infinity, L: 0, k: 0, acik: tasinan.get(sym) || [], son: {} }; tasinan.delete(sym); seviye(c); coinler.set(sym, c); return true; }
  function kapat(sym, e, ad, px, t, neden) {
    const net = yuv((e.yy * (px / e.g - 1)) * 100 - KIRILIM.ucretPct, 3); e.yol[ad] = { net, t, neden }; kirli = true;
    if (!e.satir) { e.satir = { sym, yon: e.yon, karar: e.karar, at: e.T, gt: e.gt, para: Math.round(e.para), beklenen: yuv(e.beklenen, 1), olan: yuv(e.olan, 1), net: null, stop: false, yol: e.yol }; karne.unshift(e.satir); if (karne.length > KIRILIM.keep) karne.length = KIRILIM.keep; }
    if (ad === 'SABIT') { e.satir.net = net; e.satir.stop = neden === 'STOP'; } if (YOLLAR.every(y => e.yol[y])) e.bitti = true;
  }
  // Açık işlemin 15 saniyelik pencereleri. Biten her pencere tartılır; sonuç bir sonraki pencereye kadar geçerlidir.
  function pencere(e, t) { while (t > e.w.at + KIRILIM.pencereMs) { e.bozuk = nabiz({ para: e.w.para, olan: e.yy * (e.wPx / e.w.p0 - 1) * 1e4, itkiBps: e.k }); e.pencere = (e.pencere || 0) + 1; e.w = { at: e.w.at + KIRILIM.pencereMs, para: 0, p0: e.wPx }; } }
  // Kâğıt işlem: stop anında, öbür çıkışlar 0,3 saniye sonraki ilk karşı işlemin fiyatından.
  function izle(sym, e, t, p, usd, vur) {
    if (!e.w) { e.w = { at: t, para: 0, p0: p }; e.wPx = p; } pencere(e, t); const sureMs = t - e.gt;
    if (!e.yol.SABIT && sureMs > KIRILIM.tutMs) kapat(sym, e, 'SABIT', e.cPx ?? p, t, 'SURE');
    const anPx = e.cPx ?? e.g, netPct = e.yy * (anPx / e.g - 1) * 100 - KIRILIM.ucretPct;
    for (const ad of ['UZAT', 'TARTI']) if (!e.yol[ad] && !e.iste[ad]) { const n = cikisNedeni(ad, { sureMs, netPct, bozuk: e.bozuk, uzadi: e.uzadi }); if (n) e.iste[ad] = { n, t }; }
    if (sureMs > KIRILIM.tutMs) e.uzadi = true;
    if (vur === -e.yy) { e.cPx = p; const stop = e.yy * (p / e.g - 1) <= -KIRILIM.stopPct; for (const ad of YOLLAR) if (!e.yol[ad]) { if (stop) kapat(sym, e, ad, p, t, 'STOP'); else if (e.iste[ad] && t >= e.iste[ad].t + KIRILIM.cikisGecikmeMs) kapat(sym, e, ad, p, t, e.iste[ad].n); } }
    e.w.para += e.yy * vur * usd; e.wPx = p;
  }
  // 15 saniyelik tartı biter bitmez karar. Az işlem gören coinde sonraki işlem beklenmez: zamanlayıcı da çağırır.
  function kararla(sym, e, t, p) {
    e.olan = e.y * (e.sonPx / e.p0 - 1) * 1e4; const r = tart({ para: e.para, olan: e.olan, itkiBps: e.k }); e.karar = r.karar; e.beklenen = r.beklenen; if (!e.karar) { e.bitti = true; return null; }
    sayac[e.karar === 'BIRAKTI' ? 'birakti' : 'emiyor']++; const y = e.karar === 'BIRAKTI' ? e.y : -e.y; e.yon = y > 0 ? 'LONG' : 'SHORT'; e.yy = y;
    return { sym, yon: e.yon, karar: e.karar, delindi: e.y > 0 ? 'TEPE' : 'DIP', seviye: e.sev, px: p, para: Math.round(e.para), beklenen: yuv(e.beklenen, 1), olan: yuv(e.olan, 1), at: t, delinmeAt: e.T, gelis: clock() };
  }
  const bildir = s => { if (s && typeof onSinyal === 'function') try { onSinyal(s); } catch { sayac.hata++; } return s; };
  // Borsa saati = bilgisayar saati − görülen en küçük fark (saat kayması + yolda geçen süre). Fark son 60 saniyeden bulunur.
  let fark = null, farkYeni = null, farkAt = 0;
  const farkGor = t => { const n = clock(), f = n - t; if (farkYeni === null || f < farkYeni) farkYeni = f; if (n - farkAt > 60000) { fark = farkYeni; farkYeni = f; farkAt = n; } else if (fark === null || f < fark) fark = f; };
  function tik() { if (fark === null) return 0; const t = clock() - fark; let n = 0; for (const [sym, c] of coinler) for (const e of c.acik) if (e.karar === undefined && t > e.T + KIRILIM.tartMs + 100) { n++; bildir(kararla(sym, e, e.T + KIRILIM.tartMs, e.sonPx)); } else if (e.w) pencere(e, t); return n; }
  // Robotun açık işlemi için: aynı kararın son tartısı. undefined = bu karar artık izlenmiyor (yeniden açılış, yayın kopması).
  const bozukMu = (sym, delinmeAt, delindi) => { const e = coinler.get(sym)?.acik.find(x => x.karar && x.T === delinmeAt && (x.y > 0) === (delindi === 'TEPE')); return e?.g ? { bozuk: e.bozuk || null, n: e.pencere || 0 } : undefined; };
  // Canlı işlem yayınının her satırı: t borsa saati, m = satıcı vurdu.
  function islem(sym, t, p, q, m) {
    const c = coinler.get(sym); if (!c || !(p > 0) || !(q > 0) || !(t > 0)) return null; sayac.islem++; const vur = m ? -1 : 1, usd = p * q, dk = Math.floor(t / 60000) * 60000; let b = c.b.at(-1), cikti = null;
    if (dk > b.t) { if (dk > b.t + 60000 * 3) { c.H = Infinity; c.L = 0; } // yayın koptu: seviyeler bilinmiyor
      b = { t: dk, o: b.c, h: p, l: p, c: b.c, v: 0, tb: 0 }; c.b.push(b); if (c.b.length > KIRILIM.enCokMum) c.b.shift(); seviye(c); }
    for (const e of c.acik) {
      if (e.karar === undefined) {
        if (t <= e.T + KIRILIM.tartMs) { e.para += e.y * vur * usd; e.sonPx = p; continue; }
        cikti = kararla(sym, e, t, p) || cikti; if (!e.karar) continue;
      }
      if (!e.g) { if (vur === e.yy) { e.g = p; e.gt = t; e.yol = {}; e.iste = {}; e.w = { at: t, para: 0, p0: p }; e.wPx = p; } continue; }
      izle(sym, e, t, p, usd, vur);
    }
    if (c.acik.some(e => e.bitti)) c.acik = c.acik.filter(e => !e.bitti);
    const y = p > c.H ? 1 : p < c.L ? -1 : 0; if (y && c.k > 0 && t - (c.son[y] || 0) > KIRILIM.araMs) { c.son[y] = t; sayac.delinme++; c.acik.push({ y, T: t, k: c.k, sev: y > 0 ? c.H : c.L, p0: b.c, para: y * vur * usd, sonPx: p }); if (typeof onDelindi === 'function') try { onDelindi(sym); } catch { sayac.hata++; } }
    b.h = Math.max(b.h, p); b.l = Math.min(b.l, p); b.c = p; b.v += usd; if (!m) b.tb += usd;
    return bildir(cikti);
  }
  function baglan(P) {
    if (dur || !WebSocketImpl) return; let w; try { w = new WebSocketImpl(KIRILIM.url); } catch { sayac.hata++; return; } const s = { w, P, at: clock() }; soketler.push(s);
    w.onopen = () => { try { w.send(JSON.stringify({ method: 'SUBSCRIBE', params: P.map(x => x.toLowerCase() + '@aggTrade'), id: 1 })); } catch { sayac.hata++; } };
    w.onmessage = m => { try { const d = JSON.parse(m.data); if (d?.e === 'aggTrade') { s.at = clock(); farkGor(Number(d.T)); islem(d.s, Number(d.T), Number(d.p), Number(d.q), d.m === true); } } catch { sayac.hata++; } };
    w.onerror = () => { sayac.hata++; }; w.onclose = () => { soketler = soketler.filter(x => x !== s); if (dur) return; sayac.kopma++; const t = setTimeout(() => kur(P, true).catch(() => {}), 2000); t.unref?.(); };
  }
  async function tohumAl(L) { for (let i = 0; i < L.length && !dur; i += KIRILIM.paralel) { await Promise.all(L.slice(i, i + KIRILIM.paralel).map(async s => { try { const r = await fetchImpl(`https://fapi.binance.com/fapi/v1/klines?symbol=${s}&interval=1m&limit=${KIRILIM.tohumMum}`, { signal: AbortSignal.timeout(8000) }); if (!r?.ok) throw new Error('HTTP ' + (r?.status ?? '?')); const j = await r.json(); if (Array.isArray(j) && j.length > KIRILIM.seviyeDk) tohumla(s, j); } catch (e) { hata = String(e?.message || e).slice(0, 60); } })); await bekle(KIRILIM.araBekleMs); } }
  // Önce yayın açılır, sonra mumlar okunur: arada işlem kaçmaz. Kopunca aynı coinler baştan tohumlanır.
  async function kur(P) { for (const s of P) { const A = coinler.get(s)?.acik.filter(e => e.g && !e.bitti); if (A?.length) { for (const e of A) { e.w = null; e.bozuk = null; } tasinan.set(s, A); } coinler.delete(s); } baglan(P); await tohumAl(P); }
  async function basla(L) { if (tohumda || dur) return; tohumda = true; try { const S = L.slice(0, KIRILIM.enCokCoin); for (let i = 0; i < S.length; i += KIRILIM.dilim) await kur(S.slice(i, i + KIRILIM.dilim)); } finally { tohumda = false; } }
  // Yalnız işlemde olan sürekli USDT coinleri (hisse ve endeks değil), 24 saatlik hacmi 15 milyon doların üstünde.
  async function liste() {
    const al = async u => { const r = await fetchImpl('https://fapi.binance.com' + u, { signal: AbortSignal.timeout(8000) }); if (!r?.ok) throw new Error('HTTP ' + (r?.status ?? '?')); return r.json(); };
    const [E, Q] = await Promise.all([al('/fapi/v1/exchangeInfo'), al('/fapi/v1/ticker/24hr')]), ok = new Set(E.symbols.filter(s => s.contractType === 'PERPETUAL' && s.status === 'TRADING' && s.quoteAsset === 'USDT' && s.underlyingType === 'COIN').map(s => s.symbol));
    return Q.filter(x => ok.has(x.symbol) && Number(x.quoteVolume) >= KIRILIM.enAzHacim).sort((a, b) => Number(b.quoteVolume) - Number(a.quoteVolume)).map(x => x.symbol);
  }
  // 10 saniyede bir çağrılır: ilk kurulum, sessiz kalan bağlantıyı yenileme, 30 dakikada bir yeni hacimli coinleri ekleme. Hiçbir kararı bekletmez.
  async function bakim() {
    const now = clock(); for (const s of [...soketler]) if (now - s.at > KIRILIM.sessizMs) { s.at = now; try { s.w.close(); } catch {} }
    if (dur || tohumda || typeof fetchImpl !== 'function' || now < listeBekle) return false; listeBekle = now + 1800e3;
    try { const L = (await liste()).filter(s => !coinler.has(s)).slice(0, Math.max(0, KIRILIM.enCokCoin - coinler.size)); hata = null; if (L.length) await basla(L); return true; } catch (e) { hata = String(e?.message || e).slice(0, 60); listeBekle = clock() + 60e3; return false; }
  }
  const alinan = ters => ters ? karne : karne.filter(k => k.karar === 'BIRAKTI'); // robotun işlem açtığı kararlar
  return { islem, bozukMu, tik, farkGor, tohumla, basla, bakim, dinle: (s, d = null) => { onSinyal = s; onDelindi = d; }, kapatHepsi: () => { dur = true; for (const s of soketler) try { s.w.close(); } catch {} soketler = []; }, sessiz: (now = clock()) => soketler.some(s => now - s.at > KIRILIM.sessizMs),
    durum: (ters = false) => ({ surum: KIRILIM.surum, coin: coinler.size, soket: soketler.length, hata, ...sayac, cikisAdi: KIRILIM.cikis, karne: { BIRAKTI: ozet(karne.filter(k => k.karar === 'BIRAKTI')), EMIYOR: ozet(karne.filter(k => k.karar === 'EMIYOR')), hepsi: ozet(karne), cikis: Object.fromEntries(YOLLAR.map(y => [y, { hepsi: ozet(karne.map(k => ({ sym: k.sym, net: k.yol?.[y]?.net }))), lot1: sirali(alinan(ters), y, 1), lot2: sirali(alinan(ters), y, 2) }])) }, son: karne.slice(0, 6) }),
    disari: () => { kirli = false; return { surum: KIRILIM.surum, karne }; }, kirli: () => kirli, iceri: o => { if (!Array.isArray(o?.karne)) return false; karne = o.karne.filter(k => k && typeof k.sym === 'string' && ['BIRAKTI', 'EMIYOR'].includes(k.karar) && say(k.net) && say(k.at)).slice(0, KIRILIM.keep); return true; }, _coin: s => coinler.get(s) };
}
module.exports = { KIRILIM, YOLLAR, itki, tart, nabiz, cikisNedeni, sirali, ozet, createKirilim };
