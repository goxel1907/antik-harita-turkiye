'use strict';
// R2544.361 MUM YAYINI (kullanıcı 22.12: "ms'lerde karar versinler"). Karar turunun 1,5-3 saniyesi yedi zaman diliminin mumunu yeniden indirmekle geçiyordu.
// Binance aynı mumları canlı yayınlar: burada yalnız son mumlar tutulur ve eldeki tam mum dizisinin ucuna eklenir. Ağ beklenmez.
// Kapanış yalnız borsanın "mum kapandı" işareti (x:true) gelince kesin sayılır. Arada boşluk varsa hiçbir şey eklenmez, eski yol (indirme) aynen çalışır.
const ADIM = Object.freeze({ '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '4h': 14400000 });
const DILIM = Object.keys(ADIM);
const AYAR = Object.freeze({ surum: 'R2544.361', url: 'wss://fstream.binance.com/market/ws', enCokCoin: 8 /* R2544.362: 3 lider + 4 sızan + pay */, kiraMs: 240000, sessizMs: 15000, kapaliAdet: 4 });
const say = v => { const n = Number(v); return v === null || v === undefined || v === '' || !Number.isFinite(n) ? null : n; };
const satir = k => [Number(k.t), k.o, k.h, k.l, k.c, k.v, Number(k.T), k.q, k.n, k.V, k.Q, '0'];

function createMumYayini({ WebSocketImpl = globalThis.WebSocket, clock = () => Date.now(), url = AYAR.url } = {}) {
  const veri = new Map(), kira = new Map(), abone = new Set(), sayac = { olay: 0, birlesen: 0, bosluk: 0, baglanti: 0, hata: 0 };
  let ws = null, acik = false, no = 1, sonOlay = 0, bekleme = 1000, tekrar = null, durdu = false;
  const yol = s => DILIM.map(tf => s.toLowerCase() + '@kline_' + tf);
  const gonder = (method, syms) => { if (acik && syms.length) try { ws.send(JSON.stringify({ method, params: syms.flatMap(yol), id: no++ })); } catch { sayac.hata++; } };
  function kopunca(w) {
    if (w !== ws) return; ws = null; acik = false; abone.clear(); veri.clear(); // kopukluktaki mum bilinmez: eldeki yayın atılır
    if (!durdu && kira.size && !tekrar) { tekrar = setTimeout(() => { tekrar = null; baglan(); }, bekleme); tekrar.unref?.(); bekleme = Math.min(30000, bekleme * 2); }
  }
  function baglan() {
    if (ws || durdu || !WebSocketImpl) return; let w; try { w = new WebSocketImpl(url); } catch { sayac.hata++; return; }
    ws = w; sayac.baglanti++; sonOlay = clock();
    w.onopen = () => { if (w !== ws) return; acik = true; const s = [...kira.keys()]; for (const x of s) abone.add(x); gonder('SUBSCRIBE', s); };
    w.onmessage = m => { if (w === ws) try { olay(JSON.parse(m.data)); } catch { sayac.hata++; } };
    w.onerror = () => { sayac.hata++; }; w.onclose = () => kopunca(w);
  }
  function olay(d) {
    if (d?.e !== 'kline' || !d.k || !ADIM[d.k.i]) return; const s = String(d.s || d.k.s), k = d.k, tf = k.i, now = clock(); if (!kira.has(s)) return;
    if (say(k.t) === null || say(k.T) !== Number(k.t) + ADIM[tf] - 1 || !(Number(k.l) > 0) || Number(k.h) < Number(k.l)) return;
    sonOlay = now; bekleme = 1000; sayac.olay++;
    let m = veri.get(s); if (!m) veri.set(s, m = new Map()); let e = m.get(tf); if (!e) m.set(tf, e = { kapali: [], acik: null, at: 0 });
    const r = satir(k); if (e.acik && r[0] < e.acik[0] && k.x !== true) return; // geç gelen eski mum (kapanış işareti yeni mumdan sonra da gelebilir, o atılmaz)
    if (k.x === true) { e.kapali = [...e.kapali.filter(x => x[0] !== r[0]), r].slice(-AYAR.kapaliAdet); if (e.acik && e.acik[0] <= r[0]) e.acik = null; } else if (!e.kapali.some(x => x[0] >= r[0])) e.acik = r;
    e.at = now;
  }
  // Bir coin istenince yayını açılır ve 4 dakika kirada kalır (Top 3 her turda isteği yeniler).
  function iste(sym) {
    const s = String(sym || '').toUpperCase(), now = clock(); if (!/^[A-Z0-9]{1,28}USDT$/.test(s)) return false;
    if (!kira.has(s) && kira.size >= AYAR.enCokCoin) { const eski = [...kira].sort((a, b) => a[1] - b[1])[0]; if (now - eski[1] < 20000) return false; birak(eski[0]); }
    kira.set(s, now); if (!ws && !tekrar) baglan(); if (acik && !abone.has(s)) { abone.add(s); gonder('SUBSCRIBE', [s]); } return true;
  }
  function birak(s) { kira.delete(s); veri.delete(s); if (abone.delete(s)) gonder('UNSUBSCRIBE', [s]); }
  function bakim() {
    const now = clock(); for (const [s, at] of [...kira]) if (now - at > AYAR.kiraMs) birak(s);
    if (ws && kira.size && now - sonOlay > AYAR.sessizMs) { const w = ws; kopunca(w); try { w.close(); } catch {} } else if (!ws && !tekrar && kira.size) baglan();
  }
  // Eldeki tam dizi + yayının son mumları. Boşluk varsa null (yayın kullanılmaz). Dizi boyu değişmez.
  function birlestir(sym, tf, eldeki, now = clock()) {
    const e = veri.get(sym)?.get(tf), raw = eldeki?.raw, adim = ADIM[tf]; if (!e || !adim || !Array.isArray(raw) || raw.length < 2 || !(e.at > (say(eldeki.observedAt) ?? 0)) || now - e.at > AYAR.sessizMs) return null;
    const out = raw.slice(), son = () => Number(out[out.length - 1][0]), ilkAcik = son(), kesin = new Set(e.kapali.map(r => r[0]));
    const eskiKesin = say(eldeki.requestAt) !== null && eldeki.requestAt - (ilkAcik + adim) >= 10000; // indirme mum kapandıktan 10 sn sonra yapıldıysa son satır zaten kesindir
    for (const r of [...e.kapali].sort((a, b) => a[0] - b[0])) {
      if (r[0] === son() + adim) { if (!(kesin.has(son()) || eskiKesin)) { sayac.bosluk++; return null; } out.push(r); } else { const i = out.length - 1 - Math.round((son() - r[0]) / adim); if (i >= 0 && i < out.length && Number(out[i][0]) === r[0]) out[i] = r; else if (r[0] > son()) { sayac.bosluk++; return null; } }
    }
    if (e.acik) {
      if (e.acik[0] === son() && !kesin.has(son())) out[out.length - 1] = e.acik;
      else if (e.acik[0] === son() + adim) { if (!(kesin.has(son()) || (son() === ilkAcik && eskiKesin))) { sayac.bosluk++; return null; } out.push(e.acik); }
      else if (e.acik[0] > son()) { sayac.bosluk++; return null; }
    }
    // Kapanan son mum ya borsanın "kapandı" işaretiyle ya da 10 sn sonra yapılmış okumayla kesinleşmiş olmalı; değilse eski yol okur
    const kapali = [...out].reverse().find(r => Number(r[0]) + adim <= e.at); if (!kapali || !(kesin.has(Number(kapali[0])) || eldeki.requestAt - (Number(kapali[0]) + adim) >= 10000)) return null;
    while (out.length > raw.length) out.shift(); sayac.birlesen++; return { raw: out, at: e.at };
  }
  const taze = (sym, tf, now = clock(), enCokMs = AYAR.sessizMs) => { const e = veri.get(sym)?.get(tf); return Boolean(e && now - e.at <= enCokMs); };
  const durum = () => ({ surum: AYAR.surum, bagli: acik, coin: [...kira.keys()], sonOlayMs: sonOlay ? Math.max(0, clock() - sonOlay) : null, ...sayac });
  function dur() { durdu = true; clearTimeout(tekrar); tekrar = null; const w = ws; ws = null; acik = false; try { w?.close(); } catch {} }
  return { iste, birak, bakim, birlestir, taze, durum, dur, _olay: olay, _veri: veri };
}
module.exports = { createMumYayini, ADIM, AYAR };
