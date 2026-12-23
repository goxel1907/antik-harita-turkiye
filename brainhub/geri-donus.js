'use strict';
// R2544.368 EN ÇOK GİDENİN DÖNÜŞÜ (kullanıcı 23.12: "en çok gidenin dönüşünü ekle").
// 3 dakikalık mumda RSI(14) tek mumda göreli %20 sıçrarsa "işaret" sayılır. Bütün coinler işaretten beri gittikleri yüzdeye göre sıralanır
// (bilinen adı: göreli güç sıralaması). En çok giden coinin TERSİNE girilir (bilinen adı: aşırı hareketin geri dönüşü). Stop %1,8, süre 15 dakika.
// Kural 23.12 11:58'de donduruldu. Dönüş KESİN DEĞİLDİR; her seçim önce yazılır, 15 dakika sonra ölçülür (karne).
// Bu dosya emir vermez: yalnız fiyatları toplar, coini seçer ve karneyi tutar.
const GERI = Object.freeze({ surum: 'R2544.368', mumMs: 180e3, rsi: 14, sicramaPct: 20, enAzHacim: 3e6, enEskiMum: 60, tohumMum: 99, gecMs: 20e3, tazeMs: 300e3, doluluk: 0.8,
  secimTazeMs: 60e3, tutMs: 900e3, stopPct: 0.018, uzakHedefPct: 0.5, kaymaBps: 8, tekrarMs: 5000, ucretPct: 0.1, keep: 480, paralel: 5, araMs: 250, hataBekleMs: 60e3, sinirBekleMs: 300e3, bilgiMs: 6 * 3600e3 });
const say = v => typeof v === 'number' && Number.isFinite(v);
const yuv = (v, n = 2) => say(v) ? Math.round(v * 10 ** n) / 10 ** n : null;

// Bir coinin durumuna kapanmış mum ekler. b = mumun sıra numarası, p = kapanış fiyatı. RSI Wilder'ın kendi düzeltmesiyle hesaplanır.
const yeniCoin = () => ({ son: null, p: null, n: 0, au: 0, ad: 0, rs: null, isaret: null });
function mumEkle(c, b, p) {
  if (c.son === null) { c.son = b; c.p = p; return c; }
  const N = GERI.rsi, f = p - c.p, u = Math.max(f, 0), w = Math.max(-f, 0); c.n++;
  if (c.n <= N) { c.au += u / N; c.ad += w / N; } else { c.au = (c.au * (N - 1) + u) / N; c.ad = (c.ad * (N - 1) + w) / N; }
  if (c.n >= N) {
    const rs = c.au + c.ad > 0 ? 100 * c.au / (c.au + c.ad) : 50;
    if (c.rs > 0 && f !== 0) { const d = (rs / c.rs - 1) * 100; if (Math.abs(d) >= GERI.sicramaPct) c.isaret = { yon: Math.sign(d), p0: c.p, b }; }
    c.rs = rs;
  }
  c.son = b; c.p = p; return c;
}
// İşaretten beri işaretin yönünde gidilen yüzde. İşaret mumunun kendisinde ve çok eski işarette null.
const gidis = c => c?.isaret && c.son > c.isaret.b && c.son - c.isaret.b <= GERI.enEskiMum ? c.isaret.yon * (c.p / c.isaret.p0 - 1) * 100 : null;
// coinler: Map sym → durum; b: az önce kapanan mum. En çok gidenden aza.
function sirala(coinler, b) {
  const L = []; for (const [sym, c] of coinler) { if (c.son !== b) continue; const g = gidis(c); if (g > 0) L.push({ sym, g: yuv(g, 3), gitti: c.isaret.yon > 0 ? 'LONG' : 'SHORT', yon: c.isaret.yon > 0 ? 'SHORT' : 'LONG', px: c.p, dk: (b - c.isaret.b) * GERI.mumMs / 60e3 }); }
  return L.sort((x, y) => y.g - x.g || (x.sym < y.sym ? -1 : 1));
}
// Karne: ortanca ve en iyi coin hariç ortalama her zaman yan yana. Dilimler 3 dakikada bir yazılır, birbirine biner: işlem sayısı değildir.
function karneOzeti(rows) {
  const a = rows.filter(k => say(k.net)), n = a.length; if (!n) return { n: 0, ortPct: null, ortancaPct: null, arti: 0, stop: 0, enIyiCoinHaricPct: null };
  const s = a.map(k => k.net).sort((x, y) => x - y), T = s.reduce((x, y) => x + y, 0), C = {}; for (const k of a) C[k.sym] = (C[k.sym] || 0) + k.net;
  const iyi = Object.entries(C).sort((x, y) => y[1] - x[1])[0][0], r = a.filter(k => k.sym !== iyi).map(k => k.net);
  return { n, ortPct: yuv(T / n, 3), ortancaPct: yuv(n % 2 ? s[n >> 1] : (s[n / 2 - 1] + s[n / 2]) / 2, 3), arti: s.filter(x => x > 0).length, stop: a.filter(k => k.stop).length, enIyiCoin: iyi, enIyiCoinHaricPct: r.length ? yuv(r.reduce((x, y) => x + y, 0) / r.length, 3) : null };
}

function createGeriDonus({ clock = () => Date.now(), fetchImpl = null, bekle = ms => new Promise(r => { const t = setTimeout(r, ms); t.unref?.(); }) } = {}) {
  const coinler = new Map(); let mum = null, siralama = [], secim = null, hazir = false, eksikSay = 0, uygunSay = 0, karne = [], kirli = false, calisiyor = false, dur = false, bekleKadar = 0, hata = null, istek = 0, izinli = null, bilgiAt = 0;
  async function al(url) { istek++; const r = await fetchImpl('https://fapi.binance.com' + url, { signal: AbortSignal.timeout(8000) }); if (!r?.ok) { if (r?.status === 429 || r?.status === 418) bekleKadar = clock() + GERI.sinirBekleMs; throw new Error('HTTP ' + (r?.status ?? '?')); } return r.json(); }
  // Yalnız işlemde olan sürekli USDT coinleri (hisse sözleşmeleri değil).
  async function bilgiAl() { const j = await al('/fapi/v1/exchangeInfo'), L = Array.isArray(j?.symbols) ? j.symbols.filter(s => s.contractType === 'PERPETUAL' && s.status === 'TRADING' && s.quoteAsset === 'USDT').map(s => s.symbol) : []; if (!L.length) throw new Error('COIN_LISTESI_YOK'); izinli = new Set(L); bilgiAt = clock(); }
  // Açılışta ve boşluk olunca son 99 mum borsadan alınır (istek ağırlığı 1); sonrası canlı akıştan sürer.
  async function tohum(sym) {
    const a = await al(`/fapi/v1/klines?symbol=${sym}&interval=3m&limit=${GERI.tohumMum}`); if (!Array.isArray(a)) throw new Error('MUM_YOK');
    const c = yeniCoin(), simdi = Math.floor(clock() / GERI.mumMs); for (const k of a) { const b = Math.floor(Number(k?.[0]) / GERI.mumMs), p = Number(k?.[4]); if (!(p > 0) || !(b < simdi)) continue; if (c.son !== null && b !== c.son + 1) Object.assign(c, yeniCoin()); mumEkle(c, b, p); }
    coinler.set(sym, c);
  }
  async function topla(symler) {
    if (calisiyor || dur || typeof fetchImpl !== 'function' || clock() < bekleKadar) return; calisiyor = true; let ust = 0;
    try {
      if (!izinli || clock() - bilgiAt > GERI.bilgiMs) await bilgiAl().catch(e => { hata = String(e?.message || e).slice(0, 60); if (!izinli) { bekleKadar = Math.max(bekleKadar, clock() + GERI.hataBekleMs); } }); if (!izinli) return;
      const L = symler.filter(s => izinli.has(s));
      for (let i = 0; i < L.length && !dur && clock() >= bekleKadar; i += GERI.paralel) {
        const r = await Promise.all(L.slice(i, i + GERI.paralel).map(s => tohum(s).then(() => true, e => { hata = String(e?.message || e).slice(0, 60); return false; })));
        if (r.some(Boolean)) { ust = 0; if (r.every(Boolean)) hata = null; } else if (++ust >= 3) { bekleKadar = Math.max(bekleKadar, clock() + GERI.hataBekleMs); break; }
        await bekle(GERI.araMs);
      }
    } finally { calisiyor = false; }
  }
  function karneIsle(now, rows) {
    for (const k of karne) {
      if (k.bitti) continue; const p = rows.get(k.sym)?.lastPrice, sure = now >= k.at + GERI.tutMs;
      if (now > k.at + GERI.tutMs + 60e3) { k.bitti = true; kirli = true; continue; } if (!(p > 0)) continue; // akış koptuysa ölçülmemiş sayılır
      const g = (k.yon === 'LONG' ? p / k.px - 1 : 1 - p / k.px) * 100; if (g > -GERI.stopPct * 100 && !sure) continue;
      k.net = yuv(g - GERI.ucretPct, 3); k.stop = g <= -GERI.stopPct * 100; k.bitti = true; kirli = true;
    }
  }
  // Canlı akışın her paketinde çağrılır (saniyede bir). rows: Map sym → { lastPrice, quoteVolume, updatedAt }. Ağ isteği beklenmez.
  function isle(now, rows) {
    karneIsle(now, rows); const b = Math.floor(now / GERI.mumMs), ilk = mum === null; if (b === mum) return false; const gec = ilk || b !== mum + 1 || now - b * GERI.mumMs > GERI.gecMs; mum = b; secim = null;
    const L = [...rows.values()].filter(x => x.lastPrice > 0 && x.quoteVolume >= GERI.enAzHacim && now - x.updatedAt <= GERI.tazeMs && (!izinli || izinli.has(x.symbol))), eksik = [];
    for (const x of L) { const c = coinler.get(x.symbol); if (!gec && c?.son === b - 2) mumEkle(c, b - 1, x.lastPrice); if (coinler.get(x.symbol)?.son !== b - 1) eksik.push(x.symbol); }
    const uygun = new Set(L.map(x => x.symbol)); for (const s of coinler.keys()) if (!uygun.has(s)) coinler.delete(s);
    uygunSay = L.length; eksikSay = eksik.length; if (eksik.length || clock() - bilgiAt > GERI.bilgiMs) topla(eksik).catch(() => {});
    // Coinlerin en az beşte dördü bilinmeden seçim yapılmaz: eksik liste yanlış birinci demektir.
    hazir = !!izinli && L.length > 0 && eksik.length <= L.length * (1 - GERI.doluluk); siralama = hazir ? sirala(coinler, b - 1) : []; if (!siralama.length) return true;
    secim = { ...siralama[0], at: now, mumAt: b * GERI.mumMs }; karne.unshift({ sym: secim.sym, yon: secim.yon, g: secim.g, px: secim.px, at: now, net: null, stop: false, bitti: false }); if (karne.length > GERI.keep) karne.length = GERI.keep; kirli = true; return true;
  }
  return { isle, topla, dur: () => { dur = true; }, secimAl: (now = clock()) => secim && now - secim.at <= GERI.secimTazeMs ? { ...secim } : null,
    durum: (now = clock()) => ({ surum: GERI.surum, hazir, coin: uygunSay - eksikSay, uygun: uygunSay, istek, hata, secim: secim && now - secim.at <= GERI.secimTazeMs ? { ...secim } : null, ilk: siralama.slice(0, 5), karne: karneOzeti(karne), son: karne.filter(k => say(k.net)).slice(0, 6).map(({ sym, yon, g, at, net, stop }) => ({ sym, yon, g, at, net, stop })) }),
    disari: () => { kirli = false; return { surum: GERI.surum, karne }; }, kirli: () => kirli,
    iceri: o => { if (!Array.isArray(o?.karne)) return false; karne = o.karne.filter(k => k && typeof k.sym === 'string' && ['LONG', 'SHORT'].includes(k.yon) && k.px > 0 && say(k.at)).slice(0, GERI.keep); return true; } };
}
module.exports = { GERI, yeniCoin, mumEkle, gidis, sirala, karneOzeti, createGeriDonus };
