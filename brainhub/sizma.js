'use strict';
// R2544.362 SIZMA BİRLİĞİ (kullanıcı 22.12: "top 3'e girecekleri askerler sızma olarak görüp her birini görevli askerler takip etmeli ki erken yakalayalım").
// Bütün coinlerin canlı 24 sa yükselişi 10 sn'de bir okunur. 3. sıradaki coine olan FARK ve o farkın kapanma HIZI ölçülür; varış süresi = fark / hız.
// 30 dk içinde ilk 3'e varacak görünen coin "sızan" sayılır ve boş bir takım ona bağlanır (en çok 4 takım). Eşikler önceden sabittir, kanıt değildir;
// her görev karneye yazılır: 60 dk içinde ilk 3'e girdi mi, kaç dk önce görüldü, girene kadar fiyat ne kadar gitti.
const SIZMA = Object.freeze({
  surum: 'R2544.362', ornekMs: 10e3, gecmisMs: 11 * 60e3, takim: 4,
  minHacim24: 3e6, minHacim5: 0.15e6,   // 15 M $ sınırı beklenmez; makas ve ince defter denetimi emirden önce aynen çalışır
  minArtis5: 0.3, etaDk: 30,            // 5 dk'da en az 0,3 puan tırmanış + bu hızla en çok 30 dk'da varış
  atesEtaDk: 60, atesMs: 20 * 60e3,     // ATEŞLEME ajanları coini yukarı yönde gördüyse 60 dk'ya kadar
  birakEtaDk: 90, enAzGorevMs: 3 * 60e3, sicakDk: 10,
  karneMs: 60 * 60e3, tekrarMs: 60 * 60e3, keep: 300, tazeMs: 30e3
});
const say = v => typeof v === 'number' && Number.isFinite(v);
const yuv = (v, n = 2) => say(v) ? Math.round(v * 10 ** n) / 10 ** n : null;
const ortanca = a => { const s = a.filter(say).sort((x, y) => x - y); return s.length ? (s.length % 2 ? s[s.length >> 1] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : null; };

function createSizma({ clock = () => Date.now() } = {}) {
  const gecmis = new Map(), gorev = new Map();   // sym → [[t, chg24, px, qv]] ; sym → görev
  let karne = [], sonAt = 0, kirli = false;
  const bas = (o, now, ms) => { for (let i = o.length - 1; i >= 0; i--) if (now - o[i][0] >= ms * 0.9) return o[i]; return null; };

  // satirlar: bütün coinler; top3: canlı ilk 3; atesler: ATEŞLEME ajanlarının son tespitleri
  function isle(now, satirlar, top3, atesler = []) {
    if (sonAt && now - sonAt < SIZMA.ornekMs) return false;
    sonAt = now;
    const ilk3 = new Set((top3 || []).map(x => x.symbol)), ucuncu = (top3 || [])[2]?.priceChangePercent, gorulen = new Set(), adaylar = [];
    const sirali = satirlar.filter(x => x && say(x.priceChangePercent) && x.lastPrice > 0 && x.quoteVolume >= SIZMA.minHacim24).sort((a, b) => b.priceChangePercent - a.priceChangePercent);
    const ates = new Map(); for (const t of atesler || []) if (t?.side === 'LONG' && now - t.at >= 0 && now - t.at <= SIZMA.atesMs && !ates.has(t.sym)) ates.set(t.sym, t.ajan);
    sirali.forEach((x, i) => {
      const o = gecmis.get(x.symbol) || []; gorulen.add(x.symbol);
      if (o.length && now - o.at(-1)[0] > 60e3) o.length = 0;   // akış koptuysa eski hızla yeni hız karıştırılmaz
      o.push([now, x.priceChangePercent, x.lastPrice, x.quoteVolume]);
      while (o.length && now - o[0][0] > SIZMA.gecmisMs) o.shift();
      gecmis.set(x.symbol, o);
      if (ilk3.has(x.symbol) || !say(ucuncu) || !(x.priceChangePercent > 0)) return;
      const b5 = bas(o, now, 5 * 60e3), b10 = bas(o, now, 10 * 60e3); if (!b5) return;
      const artis5 = x.priceChangePercent - b5[1], artis10 = b10 ? x.priceChangePercent - b10[1] : null, fiyat5 = x.lastPrice / b5[2] - 1, v5 = Math.max(0, x.quoteVolume - b5[3]);
      const hiz = artis5 / Math.max(1, (now - b5[0]) / 60e3), fark = Math.max(0, ucuncu - x.priceChangePercent), eta = hiz > 0 ? fark / hiz : null, a = ates.get(x.symbol) || null;
      adaylar.push({ sym: x.symbol, sira: i + 1, chg24: yuv(x.priceChangePercent), px: x.lastPrice, high: x.highPrice ?? null, low: x.lowPrice ?? null, qv: x.quoteVolume, fark: yuv(fark), artis5: yuv(artis5), artis10: yuv(artis10), v5: Math.round(v5), etaDk: yuv(eta, 1), ates: a,
        // 24 sa yüzdesi fiyat durduğu hâlde de oynar (dünkü fiyat değişir): tırmanış fiyatla da görülmeli
        uygun: fiyat5 > 0 && artis5 >= SIZMA.minArtis5 && v5 >= SIZMA.minHacim5 && eta !== null && eta <= (a ? SIZMA.atesEtaDk : SIZMA.etaDk) });
    });
    for (const s of gecmis.keys()) if (!gorulen.has(s)) gecmis.delete(s);
    const by = new Map(adaylar.map(a => [a.sym, a]));
    for (const [s, g] of gorev) {
      const a = by.get(s);
      if (ilk3.has(s)) { gorev.delete(s); continue; }          // başardı: artık Top 3 ordusunun işi
      if (!a) { if (now - g.sonAt > 60e3) gorev.delete(s); continue; }
      const duraklama = !(a.artis5 > 0) || a.etaDk === null || a.etaDk > SIZMA.birakEtaDk;
      if (duraklama && now - g.at >= SIZMA.enAzGorevMs) { gorev.delete(s); continue; }
      Object.assign(g, a, { sonAt: now });
    }
    for (const a of adaylar.filter(x => x.uygun && !gorev.has(x.sym)).sort((x, y) => x.etaDk - y.etaDk)) {
      if (gorev.size >= SIZMA.takim) {
        const son = [...gorev.values()].filter(g => now - g.at >= SIZMA.enAzGorevMs).sort((x, y) => (y.etaDk ?? 1e9) - (x.etaDk ?? 1e9))[0];
        if (!son || !((son.etaDk ?? 1e9) > a.etaDk * 2)) break;   // takım ancak iki kat yakın bir sızan için yer değiştirir
        gorev.delete(son.sym);
      }
      const dolu = new Set([...gorev.values()].map(g => g.takim)); let takim = 1; while (dolu.has(takim)) takim++;
      gorev.set(a.sym, { ...a, takim, at: now, sonAt: now, ilkPx: a.px, ilkSira: a.sira });
      if (!karne.some(k => k.sym === a.sym && now - k.at < SIZMA.tekrarMs)) { karne.unshift({ sym: a.sym, at: now, px: a.px, sira: a.sira, fark: a.fark, etaDk: a.etaDk, ates: a.ates, lehte: 0, aleyhte: 0, girdiAt: null, girdiPx: null, bitti: false }); if (karne.length > SIZMA.keep) karne.length = SIZMA.keep; kirli = true; }
    }
    const fiyat = new Map(satirlar.map(x => [x.symbol, x.lastPrice]));
    for (const k of karne) {
      if (k.bitti) continue; kirli = true;
      const p = fiyat.get(k.sym); if (now - k.at > SIZMA.karneMs) { k.bitti = true; continue; } if (!(p > 0)) continue;
      const m = (p / k.px - 1) * 100; if (m > k.lehte) k.lehte = yuv(m); if (m < k.aleyhte) k.aleyhte = yuv(m);
      if (k.girdiAt === null && ilk3.has(k.sym)) { k.girdiAt = now; k.girdiPx = p; }
    }
    return true;
  }
  function hedefler(now = clock()) { return sonAt && now - sonAt <= SIZMA.tazeMs ? [...gorev.values()].sort((a, b) => (a.etaDk ?? 1e9) - (b.etaDk ?? 1e9)).map(g => ({ ...g, sicak: say(g.etaDk) && g.etaDk <= SIZMA.sicakDk })) : []; }
  function ozet() {
    const b = karne.filter(k => k.bitti), g = b.filter(k => k.girdiAt !== null);
    return { n: b.length, bekleyen: karne.length - b.length, giren: g.length, girenPct: b.length ? Math.round(100 * g.length / b.length) : null,
      onceDk: yuv(ortanca(g.map(k => (k.girdiAt - k.at) / 60e3)), 1), girisFiyatPct: yuv(ortanca(g.map(k => (k.girdiPx / k.px - 1) * 100))),
      lehtePct: yuv(ortanca(b.map(k => k.lehte))), aleyhtePct: yuv(ortanca(b.map(k => k.aleyhte))) };
  }
  return { isle, hedefler, ozet, durum: (now = clock()) => ({ surum: SIZMA.surum, takim: SIZMA.takim, hedefler: hedefler(now), karne: ozet(), son: karne.slice(0, 8) }),
    disari: () => { kirli = false; return { surum: SIZMA.surum, karne }; }, kirli: () => kirli,
    iceri: o => { if (!Array.isArray(o?.karne)) return false; karne = o.karne.filter(k => k && typeof k.sym === 'string' && say(k.at) && k.px > 0).slice(0, SIZMA.keep); return true; } };
}
// Sızan coin savaş satırı olur: gerçek sırası korunur, kademesi SIZMA'dır.
const sizmaSatiri = h => ({ sym: h.sym, tier: 'SIZMA', rank: h.sira, chg24: h.chg24, high24: h.high, low24: h.low, volM: yuv(h.qv / 1e6), velocity: h.artis5, approach: 'SIZMA', spreadBps: null, setup: null, side: null, formations: 0, skipReason: null,
  sizma: { surum: SIZMA.surum, takim: h.takim, at: h.at, ilkPx: h.ilkPx, ilkSira: h.ilkSira, sira: h.sira, fark: h.fark, etaDk: h.etaDk, ates: h.ates, sicak: h.sicak === true } });
module.exports = { SIZMA, createSizma, sizmaSatiri };
