'use strict';
// R2544.367 YAZGI (kullanıcı 23.12: "düşünülmemişi bul, düşmanı yen").
// Borsada herkes "24 saatte en çok yükselenler" listesine bakar. O yüzde = şimdiki fiyat / 24 SAAT ÖNCEKİ fiyat.
// Paydanın önümüzdeki 90 dakikası bellidir, çünkü dün yaşandı. Yani fiyat hiç oynamasa bile listeye kimin, hangi dakikada
// gireceği ve kimin düşeceği ŞİMDİDEN YAZILIDIR. Kalabalık o dakikayı ekranda görünce öğrenir, biz 90 dakika önce biliriz.
//  • GIRER: ilk 6'da değil, yazılı dakikada girecek.   • PARLAR: listede, yüzdesi kendiliğinden en az 5 puan büyüyecek.
//  • CIKAR: ilk 6'dan yazılı dakikada düşecek.          • SONER: listede kalacak ama yüzdesi en az 5 puan eriyecek.
//  • YANKI: coinin DÜN aynı 10 dakikada yaptığı hareket bugün tekrarlanıyor mu, yoksa tersi mi oluyor?
// Kesin olan dünün yoludur. Fiyatın bugün ne yapacağı KESİN DEĞİLDİR: her tahmin para harcanmadan önce yazılır, sonra ölçülür (karne).
// Yönü hiçbir varsayım vermez: 10 dakikada bir, dün en çok oynayan 10 coinin bugünkü hareketi ölçülür. Ölçüm tutarlıysa yön odur;
// tutarlı değilse yön yoktur (Zirve iki yönde bekler). 23.12'de ilk 10 olayın 9'u "listeye giren yükselir" varsayımının tersine gitti.
// Bu dosya emir vermez; yalnız takvimi ve karneyi tutar.
const YAZGI = Object.freeze({ surum: 'R2544.367', ufukDk: 90, ilkN: 6, kalDk: 3, puan: 5, puanDk: 15, enAzHacim: 15e6,
  hesapMs: 10e3, tabanAra: 250, tabanMum: 175, tabanOnce: 15, tazelePay: 15, hataBekleMs: 60e3, sinirBekleMs: 5 * 60e3,
  isinmaDk: 20, mevziDk: 12, gecDk: 3, takim: 3, giris: 1, enCokTutMs: 15 * 60e3,
  karneOnceDk: 10, karneSonraDk: 3, tekrarDk: 30, keep: 400, yonEnAz: 10, yonPencere: 40, tazeMs: 30e3,
  yankiDk: 10, yankiCoin: 10, yankiEnAzCoin: 20, yankiEnAz: 6, yankiPencere: 36, yankiT: 2, yankiKeep: 144, yankiHedef: 3, yankiErkenDk: 7 });
const TURLER = Object.freeze(['GIRER', 'PARLAR', 'CIKAR', 'SONER']);
const say = v => typeof v === 'number' && Number.isFinite(v);
const yuv = (v, n = 2) => say(v) ? Math.round(v * 10 ** n) / 10 ** n : null;
const ortanca = a => { const s = a.filter(say).sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };
const DK = 60e3, GUN_DK = 1440;

// Coinin dün, bugünün [a, b] dakikalarına denk gelen hareketi (%).
const dunHareket = (t, a, b) => { const p = t?.get(a - GUN_DK), q = t?.get(b - GUN_DK); return p > 0 && q > 0 ? yuv((q / p - 1) * 100, 3) : null; };

// Takvim: satirlar = [{symbol, lastPrice, priceChangePercent, quoteVolume}], taban = Map sym → Map(dakika → o dakikanın açılış fiyatı).
// Dönüş: olaylar (en yakından uzağa) ve önümüzdeki her dakikanın ilk 6'sı.
function takvim(now, satirlar, taban) {
  const m0 = Math.floor(now / DK), U = YAZGI.ufukDk, C = [];
  for (const x of satirlar) {
    const t = taban.get(x.symbol); if (!t || !(x.lastPrice > 0) || !say(x.priceChangePercent) || !(x.quoteVolume >= YAZGI.enAzHacim)) continue;
    const p = new Array(U + 1); p[0] = x.priceChangePercent; let tam = true;
    for (let d = 1; d <= U; d++) { const b = t.get(m0 + d - GUN_DK); if (!(b > 0)) { tam = false; break; } p[d] = (x.lastPrice / b - 1) * 100; }
    if (tam) C.push({ sym: x.symbol, px: x.lastPrice, p, ic: new Array(U + 1).fill(false) });
  }
  const liste = []; if (C.length <= YAZGI.ilkN) return { olaylar: [], liste, coin: C.length };
  for (let d = 0; d <= U; d++) { const s = [...C].sort((a, b) => b.p[d] - a.p[d] || (a.sym < b.sym ? -1 : 1)).slice(0, YAZGI.ilkN); for (const c of s) c.ic[d] = true; liste.push(s.map(c => [c.sym, yuv(c.p[d])])); }
  const olaylar = [];
  for (const c of C) {
    // Bir coinin birden çok olayı olabilir (önce parlar, sonra söner): sırayla yazılır, en çok 4.
    const kalir = (d, v) => { for (let k = 0; k < YAZGI.kalDk; k++) if (d + k > U || c.ic[d + k] !== v) return false; return true; };
    let ic = c.ic[0], son = 0, say4 = 0;
    for (let d = 1; d <= U && say4 < 4; d++) {
      let tur = null, dk = d;
      if (c.ic[d] !== ic) { if (kalir(d, !ic)) { tur = ic ? 'CIKAR' : 'GIRER'; ic = !ic; } }
      else if (ic) {
        const f = c.p[d] - c.p[Math.max(son, d - YAZGI.puanDk)];
        // Sıçramanın en uç dakikası olaydır: kalabalık en büyük yüzdeyi o an görür.
        if (Math.abs(f) >= YAZGI.puan) { const s = Math.sign(f); while (dk + 1 <= U && c.ic[dk + 1] && s * (c.p[dk + 1] - c.p[dk]) > 0) dk++; tur = s > 0 ? 'PARLAR' : 'SONER'; }
      }
      if (!tur) continue;
      olaylar.push({ sym: c.sym, tur, dk, at: (m0 + dk) * DK, px: c.px, simdi: yuv(c.p[0]), olacak: yuv(c.p[dk]), dun: dunHareket(taban.get(c.sym), m0 + dk - YAZGI.yankiDk, m0 + dk), sira: c.ic[dk] ? liste[dk].findIndex(x => x[0] === c.sym) + 1 : null }); son = dk; d = dk; say4++;
    }
  }
  return { olaylar: olaylar.sort((a, b) => a.dk - b.dk || (a.sym < b.sym ? -1 : 1)), liste, coin: C.length };
}

// Olay türünün karnesi. Yön ancak en az 10 örnekte toplam, ortanca ve en iyi sonuç hariç toplam aynı şeyi söylerse vardır.
const tutarli = (a, enAz) => { if (a.length < enAz) return 0; for (const s of [1, -1]) { const b = a.map(x => s * x), t = b.reduce((x, y) => x + y, 0); if (t > 0 && ortanca(b) > 0 && t - Math.max(...b) > 0) return s; } return 0; };
const yonAdi = s => s > 0 ? 'LONG' : s < 0 ? 'SHORT' : null;
function turKarnesi(rows, tur) {
  const a = rows.filter(k => k.tur === tur && say(k.fark)).slice(0, YAZGI.yonPencere).map(k => k.fark), t = a.reduce((x, y) => x + y, 0);
  return { n: a.length, ortPct: a.length ? yuv(t / a.length, 3) : null, ortancaPct: yuv(ortanca(a), 3), yukari: a.filter(x => x > 0).length, yon: yonAdi(tutarli(a, YAZGI.yonEnAz)) };
}
// Yankı karnesi. dilimler: [{at, e}], e = dün en çok oynayan 10 coinin dünkü yönündeki bugünkü ortalama hareketi (%, piyasa düşülmüş).
// yon: +1 dün tekrarlanıyor, −1 tersi oluyor, 0 belirsiz.
function yankiKarnesi(dilimler) {
  const a = dilimler.slice(0, YAZGI.yankiPencere).map(d => d.e).filter(say), n = a.length; if (!n) return { n: 0, ortPct: null, ortancaPct: null, arti: 0, t: null, enIyiHaricPct: null, yon: 0 };
  const m = a.reduce((x, y) => x + y, 0) / n, sd = n > 1 ? Math.sqrt(a.reduce((x, y) => x + (y - m) ** 2, 0) / (n - 1)) : 0, t = sd > 0 ? m / (sd / Math.sqrt(n)) : null, s = tutarli(a, YAZGI.yankiEnAz);
  return { n, ortPct: yuv(m, 3), ortancaPct: yuv(ortanca(a), 3), arti: a.filter(x => x > 0).length, t: yuv(t), enIyiHaricPct: n > 1 ? yuv((m * n - Math.max(...a)) / (n - 1), 3) : null, yon: t !== null && Math.abs(t) >= YAZGI.yankiT ? s : 0 };
}

function createYazgi({ clock = () => Date.now(), fetchImpl = null, bekle = ms => new Promise(r => { const t = setTimeout(r, ms); t.unref?.(); }) } = {}) {
  const taban = new Map(); let sonHesap = 0, son = { olaylar: [], liste: [], coin: 0 }, sonAt = 0, karne = [], kirli = false, fiyatlar = new Map(), calisiyor = false, dur = false, bekleKadar = 0, hata = null, istek = 0;
  let dilimler = [], acikDilim = null; // yankı: kapanan dilimler ve şu an ölçülen dilim (yalnız bellekte)
  const acikPiyasa = new Map(); // karne kimliği → kayıt anındaki bütün fiyatlar (piyasanın genel hareketi düşülür); yalnız bellekte
  const yeter = (sym, now, pay = 0) => { const t = taban.get(sym), m = Math.floor(now / DK) - GUN_DK; return !!t && t.has(m + 1) && t.has(m + YAZGI.ufukDk + pay); };
  // Dünkü dakikalar (borsa istek ağırlığı coin başına 2): coin başına ~55 dakikada bir, sırayla ve aralıklı; bitmeden 15 dk önce tazelenir.
  async function tabanAl(sym) {
    const now = clock(), bas = (Math.floor(now / DK) - GUN_DK - YAZGI.tabanOnce) * DK; istek++; // 15 dk öncesi: yakın olayın dünkü hareketi baştan görülür
    const r = await fetchImpl(`https://fapi.binance.com/fapi/v1/klines?symbol=${sym}&interval=1m&startTime=${bas}&limit=${YAZGI.tabanMum}`, { signal: AbortSignal.timeout(8000) });
    if (!r?.ok) { if (r?.status === 429 || r?.status === 418) bekleKadar = clock() + YAZGI.sinirBekleMs; throw new Error('HTTP ' + (r?.status ?? '?')); }
    const a = await r.json(); if (!Array.isArray(a)) throw new Error('MUM_YOK'); const t = new Map(); for (const k of a) { const p = Number(k?.[1]); if (p > 0) t.set(Math.floor(k[0] / DK), p); } taban.set(sym, t);
  }
  async function topla(symler) {
    if (calisiyor || dur || typeof fetchImpl !== 'function' || clock() < bekleKadar) return; calisiyor = true; let ust = 0;
    try {
      for (const s of symler) {
        if (dur || clock() < bekleKadar) break;
        try { await tabanAl(s); ust = 0; hata = null; } catch (e) { hata = String(e?.message || e).slice(0, 60); if (++ust >= 3) { bekleKadar = Math.max(bekleKadar, clock() + YAZGI.hataBekleMs); break; } }
        await bekle(YAZGI.tabanAra);
      }
    } finally { calisiyor = false; }
  }
  function karneIsle(now, fiyat) {
    for (const k of karne) {
      if (k.bitti || now < k.bit) continue; k.bitti = true; kirli = true;
      const p = fiyat.get(k.id.split('@')[0]), P = acikPiyasa.get(k.id); acikPiyasa.delete(k.id);
      if (!(p > 0) || !P || now - k.bit > 60e3) continue; // yeniden açılış ya da akış kopması: ölçülmemiş sayılır
      const g = ortanca([...P].map(([s, x]) => { const y = fiyat.get(s); return y > 0 ? (y / x - 1) * 100 : null; })); k.sonPx = p; k.fark = yuv((p / k.px - 1) * 100 - (g ?? 0), 3);
    }
    for (const o of son.olaylar) {
      if (o.dk > YAZGI.karneOnceDk || o.dk < YAZGI.karneOnceDk - 2 || !(o.px > 0)) continue; // olaydan ~10 dk önce yazılır
      if (karne.some(k => k.sym === o.sym && k.tur === o.tur && Math.abs(o.at - k.olayAt) < YAZGI.tekrarDk * DK)) continue;
      const id = o.sym + '@' + o.at; karne.unshift({ id, sym: o.sym, tur: o.tur, at: now, olayAt: o.at, bit: o.at + YAZGI.karneSonraDk * DK, px: o.px, simdi: o.simdi, olacak: o.olacak, fark: null, sonPx: null, bitti: false });
      acikPiyasa.set(id, new Map(fiyat)); if (karne.length > YAZGI.keep) for (const k of karne.splice(YAZGI.keep)) acikPiyasa.delete(k.id); kirli = true;
    }
  }
  // Dün [a, a+10] dakikasında en çok oynayan coinler: [sym, dünkü hareket − ortanca].
  function yankiSira(syms, a) {
    const L = syms.map(s => [s, dunHareket(taban.get(s), a, a + YAZGI.yankiDk)]).filter(x => x[1] !== null); if (L.length < YAZGI.yankiEnAzCoin) return [];
    const m = ortanca(L.map(x => x[1])); return L.map(([s, x]) => [s, yuv(x - m, 3)]).filter(x => x[1] !== 0).sort((x, y) => Math.abs(y[1]) - Math.abs(x[1])).slice(0, YAZGI.yankiCoin);
  }
  // 10 dakikalık örtüşmeyen dilimler. Sıralama dilim BAŞLARKEN yazılır, sonuç bitince okunur.
  function yankiIsle(now, fiyat) {
    const D = YAZGI.yankiDk, b = Math.floor(now / DK / D) * D; if (acikDilim?.b === b) return; const o = acikDilim; acikDilim = null;
    if (o && o.b + D === b && now - b * DK <= 60e3) {
      const f = s => { const p = o.px.get(s), q = fiyat.get(s); return p > 0 && q > 0 ? (q / p - 1) * 100 : null; }, g = ortanca([...o.px.keys()].map(f)), v = o.sira.map(([s, x]) => { const r = f(s); return r === null || g === null ? null : Math.sign(x) * (r - g); }).filter(say);
      if (v.length >= YAZGI.yankiCoin / 2) { dilimler.unshift({ at: o.b * DK, e: yuv(v.reduce((x, y) => x + y, 0) / v.length, 4), n: v.length }); if (dilimler.length > YAZGI.yankiKeep) dilimler.length = YAZGI.yankiKeep; kirli = true; }
    }
    if (now - b * DK > 60e3) return; const sira = yankiSira([...fiyat.keys()], b); if (sira.length) acikDilim = { b, sira, px: new Map(fiyat) };
  }
  // Liste akışından ~10 sn'de bir çağrılır; ağ isteği burada beklenmez.
  function isle(now, satirlar) {
    if (sonHesap && now - sonHesap < YAZGI.hesapMs) return false; sonHesap = now;
    const L = satirlar.filter(x => x && x.lastPrice > 0 && x.quoteVolume >= YAZGI.enAzHacim).sort((a, b) => b.priceChangePercent - a.priceChangePercent);
    const eksik = L.filter(x => !yeter(x.symbol, now)), taze = L.filter(x => !yeter(x.symbol, now, YAZGI.tazelePay)); if (taze.length) topla([...new Set([...eksik, ...taze].map(x => x.symbol))]).catch(() => {});
    const sinir = Math.floor(now / DK) - GUN_DK - 2, canli = new Set(satirlar.map(x => x.symbol)); for (const [s, t] of taban) { if (!canli.has(s) || !([...t.keys()].at(-1) > sinir)) taban.delete(s); }
    // Listenin en az beşte dördünün dünü bilinmeden takvim yayınlanmaz: eksik coin yanlış sıra demektir.
    if (!L.length || L.length - eksik.length < L.length * 0.8 || L.slice(0, YAZGI.ilkN).some(x => !yeter(x.symbol, now))) { son = { olaylar: [], liste: [], coin: L.length - eksik.length }; return true; }
    son = takvim(now, L, taban); sonAt = now; fiyatlar = new Map(L.map(x => [x.symbol, x.lastPrice])); karneIsle(now, fiyatlar); yankiIsle(now, fiyatlar); return true;
  }
  // Taze olmayan takvim boş döner. dk: olaya kalan süre, her okumada yeniden sayılır. yon null ise yön ölçülememiştir.
  function olaylar(now = clock()) {
    if (!sonAt || now - sonAt > YAZGI.tazeMs) return []; const yk = yankiKarnesi(dilimler).yon, tk = Object.fromEntries(TURLER.map(t => [t, turKarnesi(karne, t).yon]));
    const A = son.olaylar.map(o => ({ ...o, dk: yuv((o.at - now) / DK, 1), yon: tk[o.tur] ?? (say(o.dun) ? yonAdi(yk * Math.sign(o.dun)) : null) }));
    if (yk) { // yön ölçülmüşse: başlamakta olan dilimde dün en çok oynayan coinler de hedeftir
      const D = YAZGI.yankiDk, m = now / DK; let b = Math.floor(m / D) * D; if (b + D - m < YAZGI.yankiErkenDk) b += D;
      for (const [s, x] of yankiSira([...fiyatlar.keys()], b).slice(0, YAZGI.yankiHedef)) A.push({ sym: s, tur: 'YANKI', at: (b + D) * DK, dk: yuv(b + D - m, 1), px: fiyatlar.get(s) ?? null, simdi: null, olacak: null, dun: x, sira: null, yon: yonAdi(yk * Math.sign(x)) });
    }
    return A.filter(o => o.dk > 0).sort((a, b) => a.dk - b.dk);
  }
  function ozet() { return Object.fromEntries(TURLER.map(t => [t, turKarnesi(karne, t)])); }
  return { isle, olaylar, ozet, topla, dur: () => { dur = true; },
    durum: (now = clock()) => ({ surum: YAZGI.surum, hazir: sonAt > 0 && now - sonAt <= YAZGI.tazeMs, coin: son.coin, istek, hata, olaylar: olaylar(now).slice(0, 12), karne: ozet(), yanki: yankiKarnesi(dilimler), bekleyen: karne.filter(k => !k.bitti).length, liste: [15, 30, 60, 90].map(d => ({ dk: d, ilk: (son.liste[d] || []).slice(0, 3) })) }),
    disari: () => { kirli = false; return { surum: YAZGI.surum, karne, dilimler }; }, kirli: () => kirli,
    iceri: o => { if (!Array.isArray(o?.karne)) return false; karne = o.karne.filter(k => k && typeof k.id === 'string' && TURLER.includes(k.tur) && say(k.olayAt) && say(k.bit) && k.px > 0).slice(0, YAZGI.keep); dilimler = (Array.isArray(o.dilimler) ? o.dilimler : []).filter(d => say(d?.at) && say(d.e)).slice(0, YAZGI.yankiKeep); return true; } };
}
module.exports = { YAZGI, takvim, turKarnesi, yankiKarnesi, createYazgi };
