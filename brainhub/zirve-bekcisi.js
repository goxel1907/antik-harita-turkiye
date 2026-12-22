'use strict';
// R2544.358 ZİRVE VE ZARAR BEKÇİLERİ (kullanıcı 22.12: "zirve noktasını neden tahmin edemiyor, asker eksikliği mi var … zararda R'lar uzuyor").
// Açık Hilal işlemini yarım saniyede bir izler. Dokuz asker "dönüyor" (+1) ya da "sürüyor" (−1) der; susabilir.
// TEPE  → kalan kâr hemen alınır (yarısı satılmış olsa da).   NEFES → stop bu sırada girişin dibine çekilmez.
// COKUS → YALNIZ ÖLÇÜM (kullanıcı onayı 22.12): 60 sn sonrası karneye yazılır, işlemi kapatmaz. Temiz sınavda +0,40R kazananı −0,49R'de kesiyordu.
// YARIM HAMLE: erken iptal (−0,50R) bir kez +0,20R gören işlemi korumuyordu; o işlem tam stopa (−1,1R) gidiyordu.
// 02-22.12, 572 gerçek CANLI işlem: önce ≥ 0,2R görüp STOP olan 82 işlem −369 $ (dönem neti −252 $). Aynı −0,50R sınırı artık onlara da uygulanır.
// BTC'ye bakmaz (kullanıcı 09.12: Top 3 BTC'nin durumuna bakmaz). Yalnız risk azaltan karar verir; giriş, marj ve kaldıraca dokunmaz. Ağ isteği yoktur, yalnız canlı akış okunur.
const fs = require('node:fs'), path = require('node:path');

const BEKCI = Object.freeze({
  surum: 'R2544.358', izMs: 180000, tazeMs: 3000,
  karR: 0.35, enAzKarR: 0.20, tepeOy: 4, tepeNet: 0.35, rafOy: 3, rafNet: 0.20,
  nefesOy: 3, nefesNet: -0.25, nefesToplamMs: 60000,
  geriVermeR: 0.60, geriVermePay: 0.30, geriVermeEnAz: 0.20, geriVermeOy: 3, geriVermeNet: 0.20,
  yarimEnAzBestR: 0.20, yarimKesR: 0.50, yarimKesPct: 0.0056, yarimEnCokR: 0.72,
  cokusKapatir: false, zararR: -0.20, cokusOy: 5, cokusNet: 0.45, teyitMs: 1000, enAzYasMs: 15000,
  oyAraMs: 20000, olcumMs: 60000, gurultuR: 0.05, onsel: 20, kayitMs: 15000, enCokBekleyen: 400
});
const BEKCI_TR = Object.freeze({
  TAVAN: 'Tavanı geçemiyor', RAF: 'Raf kırıldı', HIZ: 'Hız kaybı', AKIS: 'Ters akış', DUVAR: 'Karşı duvar', IGNE: 'İğne reddi',
  EMILIM: 'Hacim var, fiyat gitmiyor', FARK: 'Alım-satım farkı', DARBE: 'Karşı darbe ve ordu'
});
const sayi = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);
const r2 = v => Math.round(v * 100) / 100;

// Aralık (now−bas, now−son]: ayrık pencereler; tek kaynaktan hesaplanır. lehte = işlem yönünde vuran para payı.
function dilim(trades, now, bas, son, y) {
  let leh = 0, top = 0, n = 0, ilk = null, sonPx = null;
  for (const t of trades) {
    if (!(t.at > now - bas && t.at <= now - son)) continue;
    n++; top += t.quote; if (t.sign === y) leh += t.quote; if (ilk === null) ilk = t.price; sonPx = t.price;
  }
  return n && top > 0 ? { n, pay: leh / top, usd: top, fark: 2 * leh - top, git: y * (sonPx / ilk - 1) } : null;
}

function bekciOylari({ iz, trades = [], now, y, slPct, snap = null, ordu = null }) {
  const oy = {}, ver = (id, don, sur) => { if (don !== sur) oy[id] = don ? 1 : -1; };
  const cur = iz.at(-1)[1];
  // TAVAN: en iyi fiyat ≥ 20 sn'dir aşılmadı ve en az 2 ayrı deneme geri çevrildi.
  let tepe = -Infinity, tepeAt = 0; for (const [t, r] of iz) if (r > tepe + 0.02) { tepe = r; tepeAt = t; }
  let deneme = 0, icinde = true; for (const [t, r] of iz) { if (t <= tepeAt) continue; if (icinde && r < tepe - 0.18) icinde = false; else if (!icinde && r >= tepe - 0.12) { icinde = true; deneme++; } }
  const tepeYasi = now - tepeAt;
  ver('TAVAN', tepeYasi >= 20000 && deneme >= 2 && cur < tepe - 0.05, tepeYasi <= 5000 && cur >= tepe - 0.05);
  // RAF: son 3 sn hariç önceki 45 sn'lik dar bölgenin tabanı kırıldı / tavanı aşıldı.
  const raf = iz.filter(([t]) => t > now - 48000 && t <= now - 3000); let rafKirik = false;
  if (raf.length >= 20 && raf.at(-1)[0] - raf[0][0] >= 25000) {
    const alt = Math.min(...raf.map(x => x[1])), ust = Math.max(...raf.map(x => x[1]));
    if (ust - alt <= 0.45) { rafKirik = cur < alt - 0.02; ver('RAF', rafKirik, cur > ust + 0.02); }
  }
  const d5 = dilim(trades, now, 5000, 0, y), d25 = dilim(trades, now, 30000, 5000, y), d15 = dilim(trades, now, 15000, 0, y), o15 = dilim(trades, now, 30000, 15000, y);
  const R = g => g / slPct;
  if (d5?.n >= 5 && d25?.n >= 15) ver('HIZ', R(d25.git) >= 0.20 && R(d5.git) <= 0, R(d25.git) >= 0.10 && R(d5.git) >= 0.08);
  if (d5?.n >= 5 && d15?.n >= 12) ver('AKIS', d5.pay <= 0.40 && d15.pay <= 0.45, d5.pay >= 0.58 && d15.pay >= 0.54);
  if (d15?.n >= 15) ver('EMILIM', d15.pay >= 0.57 && R(d15.git) <= 0.02, d15.pay <= 0.43 && R(d15.git) >= -0.02);
  if (d15?.n >= 15 && o15?.n >= 15) ver('FARK', o15.fark > 0 && d15.fark < -0.10 * d15.usd, d15.fark > 0 && d15.fark >= o15.fark && R(d15.git) > 0);
  const der = sayi(snap?.depth20Imbalance), w = snap?.level1Ofi?.windows?.['15s'], ofi = w?.available === true && (sayi(w.transitions) ?? 0) >= 2 ? sayi(w.normalizedOfi) : null;
  if (der !== null && ofi !== null) ver('DUVAR', y * der <= -0.25 && y * ofi <= -0.10, y * der >= 0.25 && y * ofi >= 0.10);
  // İĞNE: son 60 sn'lik mumda lehte uç bırakılmış, boyun yarısından çoğu geri verilmiş.
  const dk = iz.filter(([t]) => t > now - 60000);
  if (dk.length >= 40) { const ust = Math.max(...dk.map(x => x[1])), alt = Math.min(...dk.map(x => x[1])), boy = ust - alt; if (boy >= 0.25) ver('IGNE', (ust - cur) / boy >= 0.60, (ust - cur) / boy <= 0.15); }
  if (ordu) { const c = ordu.karinca?.cember?.sinyal, taze = c && now - c.at >= 0 && now - c.at <= 8000 ? (c.side === (y > 0 ? 'LONG' : 'SHORT') ? 1 : -1) : 0;
    const net = y * ((sayi(ordu.net) ?? 0) + (sayi(ordu.serden?.net) ?? 0) + (sayi(ordu.donanim?.net) ?? 0)); ver('DARBE', taze < 0 || net <= -0.40, taze > 0 || net >= 0.40); }
  return { oy, tepe, tepeYasi, deneme, rafKirik };
}

// Kâr kilidi olmayan ve zirvesi 0,20R ile 1R arasında kalan işlem için −0,50R sınırı (erken iptalin sınırıyla aynı hesap).
function yarimHamle(l, now = Date.now()) {
  if (!l || l.status !== 'OPEN' || !(sayi(l.slPct) > 0) || l.partialDone === true || l.roiAvci || l.top6Model || ['BASABAS', 'IZ_SUREN'].includes(l.stopPhase)) return false;
  if (!(sayi(l.priceAt) > 0) || now < l.priceAt || now - l.priceAt > 5000 || sayi(l.curPct) === null) return false;
  const best = (sayi(l.bestPct) ?? 0) / l.slPct, kes = Math.min(BEKCI.yarimEnCokR, Math.max(BEKCI.yarimKesR, BEKCI.yarimKesPct / l.slPct));
  return best >= BEKCI.yarimEnAzBestR && l.curPct / l.slPct <= -kes;
}

function createZirveBekcisi({ dataDir = null, clock = () => Date.now() } = {}) {
  const dosya = dataDir ? path.join(dataDir, 'spartacus', 'zirve-bekcisi.json') : null, idler = Object.keys(BEKCI_TR);
  const karne = Object.fromEntries(idler.map(k => [k, { n: 0, dogru: 0, sonuc: [] }]));
  const hukum = { TEPE: { n: 0, dogru: 0, topR: 0 }, NEFES: { n: 0, dogru: 0, topR: 0 }, COKUS: { n: 0, dogru: 0, topR: 0 } };
  const alan = new Map(), bekleyen = []; let kirli = false, sonKayit = 0;
  if (dosya) try {
    const h = JSON.parse(fs.readFileSync(dosya, 'utf8')), gecerli = v => v && Number.isInteger(v.n) && Number.isInteger(v.dogru) && v.dogru >= 0 && v.n >= v.dogru;
    for (const k of idler) if (gecerli(h?.karne?.[k])) karne[k] = { n: h.karne[k].n, dogru: h.karne[k].dogru, sonuc: (Array.isArray(h.karne[k].sonuc) ? h.karne[k].sonuc : []).filter(x => x === 0 || x === 1).slice(-120) };
    for (const k of Object.keys(hukum)) if (gecerli(h?.hukum?.[k])) hukum[k] = { n: h.hukum[k].n, dogru: h.hukum[k].dogru, topR: sayi(h.hukum[k].topR) ?? 0 };
  } catch {}
  const kaydet = (zorla = false) => {
    const now = clock(); if (!dosya || !kirli || (!zorla && now - sonKayit < BEKCI.kayitMs)) return; sonKayit = now; kirli = false;
    try { fs.mkdirSync(path.dirname(dosya), { recursive: true }); fs.writeFileSync(dosya + '.tmp', JSON.stringify({ surum: BEKCI.surum, at: now, karne, hukum })); fs.renameSync(dosya + '.tmp', dosya); } catch {}
  };
  const agirlik = id => { const s = karne[id].sonuc, p = (s.reduce((a, b) => a + b, 0) + BEKCI.onsel / 2) / (s.length + BEKCI.onsel); return Math.min(2, Math.max(0, 1 + (p - 0.5) * 10)); };
  // Tahmin önce yazılır, 60 sn sonra o anki fiyatla notlanır. Gürültü (|R| < 0,05) ve verisi geç kalan tahmin sayılmaz.
  function sonuclandir(sym, mid, now) {
    for (let i = bekleyen.length - 1; i >= 0; i--) {
      const b = bekleyen[i], yas = now - b.at; if (yas > BEKCI.olcumMs + 15000) { bekleyen.splice(i, 1); continue; }
      if (b.sym !== sym || yas < BEKCI.olcumMs) continue;
      const g = b.y * (mid / b.px - 1) / b.slPct; bekleyen.splice(i, 1);
      if (b.hukum) { const h = hukum[b.hukum], kazanc = b.v > 0 ? -g : g; h.n++; h.topR = r2(h.topR + kazanc); if (kazanc > 0) h.dogru++; kirli = true; continue; }
      if (Math.abs(g) < BEKCI.gurultuR) continue;
      const d = b.v > 0 ? g < 0 : g > 0, k = karne[b.id]; k.n++; if (d) k.dogru++; k.sonuc.push(d ? 1 : 0); if (k.sonuc.length > 120) k.sonuc.shift(); kirli = true;
    }
  }
  function izle({ lot, snap, ordu = null } = {}) {
    const now = clock(), bid = sayi(snap?.bid), ask = sayi(snap?.ask), sl = sayi(lot?.slPct), e = sayi(lot?.entryPrice);
    if (!lot || lot.status !== 'OPEN' || !(sl > 0) || !(e > 0) || !(bid > 0) || !(ask >= bid)) return null;
    const at = sayi(snap.bookAsOf); if (at === null || now - at > BEKCI.tazeMs) return null;
    const y = lot.side === 'LONG' ? 1 : lot.side === 'SHORT' ? -1 : 0; if (!y) return null;
    let a = alan.get(lot.id); if (!a) { alan.set(lot.id, a = { iz: [], sonOy: {}, tepeIlk: null, cokusIlk: null, nefesMs: 0, nefesAt: null, sonHukum: {} }); if (alan.size > 40) for (const [k, v] of alan) if (k !== lot.id && !(now - (v.son?.at ?? 0) <= 10000)) alan.delete(k); } // izlenen işlem asla silinmez
    if (a.iz.length && now - a.iz.at(-1)[0] > 10000) a.iz = []; // akış koptuysa eski uçla karar verilmez
    const mid = (bid + ask) / 2, cur = y * ((y > 0 ? bid : ask) / e - 1) / sl; // gerçekten satılabilecek fiyat
    a.iz.push([now, cur]); while (a.iz[0][0] < now - BEKCI.izMs) a.iz.shift();
    sonuclandir(lot.sym, mid, now);
    const trades = (Array.isArray(snap._recentTrades30s) ? snap._recentTrades30s : []).filter(t => t && t.at > now - 30000 && t.at <= now && t.price > 0 && t.quote > 0);
    const o = bekciOylari({ iz: a.iz, trades, now, y, slPct: sl, snap, ordu });
    const best = Math.max((sayi(lot.bestPct) ?? 0) / sl, o.tepe); let D = 0, S = 0, nD = 0, nS = 0; const donen = [], suren = [];
    for (const [id, v] of Object.entries(o.oy)) {
      const w = agirlik(id); if (v > 0) { D += w; if (w > 0) { nD++; donen.push(id); } } else { S += w; if (w > 0) { nS++; suren.push(id); } }
      if (now - (a.sonOy[id] ?? -Infinity) >= BEKCI.oyAraMs && bekleyen.length < BEKCI.enCokBekleyen) { a.sonOy[id] = now; bekleyen.push({ id, v, sym: lot.sym, y, px: mid, slPct: sl, at: now }); }
    }
    const net = (D - S) / (D + S + 2), yas = now - (sayi(lot.openedAt) ?? now); let durum = 'BEKLE', neden = null;
    const teyit = (kosul, alanAdi) => { if (!kosul) { a[alanAdi] = null; return false; } a[alanAdi] ??= now; return now - a[alanAdi] >= BEKCI.teyitMs; };
    const karda = best >= BEKCI.karR && cur >= BEKCI.enAzKarR;
    const raf = karda && o.rafKirik && o.tepeYasi >= 20000 && nD >= BEKCI.rafOy && net >= BEKCI.rafNet;
    // GERİ VERME: ≥ 0,6R görmüş işlem zirvenin %30'undan fazlasını geri verirken askerler de "dönüyor" diyorsa beklenmez.
    const geri = karda && best >= BEKCI.geriVermeR && best - cur >= Math.max(BEKCI.geriVermeEnAz, BEKCI.geriVermePay * best) && nD >= BEKCI.geriVermeOy && net >= BEKCI.geriVermeNet;
    const cogunluk = teyit(karda && nD >= BEKCI.tepeOy && net >= BEKCI.tepeNet, 'tepeIlk');
    const cokus = teyit(yas >= BEKCI.enAzYasMs && cur <= BEKCI.zararR && nD >= BEKCI.cokusOy && net >= BEKCI.cokusNet, 'cokusIlk');
    if (raf || geri || cogunluk) { durum = 'TEPE'; neden = raf ? 'RAF_KIRILDI' : geri ? 'GERI_VERME' : 'COGUNLUK'; }
    else if (cokus) { durum = 'COKUS'; neden = 'COGUNLUK'; }
    else if (nS >= BEKCI.nefesOy && net <= BEKCI.nefesNet && cur > 0) durum = 'NEFES';
    if (durum === 'NEFES') { if (a.nefesAt !== null) a.nefesMs += now - a.nefesAt; a.nefesAt = now; } else a.nefesAt = null;
    const nefes = durum === 'NEFES' && a.nefesMs <= BEKCI.nefesToplamMs; // stop çekmeyi en çok toplam 60 sn erteler
    if (durum !== 'BEKLE' && now - (a.sonHukum[durum] ?? -Infinity) >= BEKCI.olcumMs) { a.sonHukum[durum] = now; bekleyen.push({ hukum: durum, v: durum === 'NEFES' ? -1 : 1, sym: lot.sym, y, px: mid, slPct: sl, at: now }); }
    a.son = { at: now, sym: lot.sym, durum, neden, nefes, curR: r2(cur), bestR: r2(best), net: r2(net), donen, suren, tepeYasiSn: Math.round(o.tepeYasi / 1000), deneme: o.deneme };
    kaydet(); return a.son;
  }
  const oku = id => { const s = alan.get(id)?.son; return s && clock() - s.at >= 0 && clock() - s.at <= 3000 ? s : null; };
  const olc = (sym, snap) => { const b = sayi(snap?.bid), k = sayi(snap?.ask); if (b > 0 && k >= b && bekleyen.some(x => x.sym === sym)) { sonuclandir(sym, (b + k) / 2, clock()); kaydet(); } };
  const status = () => ({ surum: BEKCI.surum, bekleyen: bekleyen.length, acik: [...alan.values()].map(x => x.son).filter(s => s && clock() - s.at <= 5000),
    hukum: Object.fromEntries(Object.entries(hukum).map(([k, h]) => [k, { n: h.n, isabetPct: h.n ? Math.round(100 * h.dogru / h.n) : null, ortR: h.n ? r2(h.topR / h.n) : null }])),
    askerler: idler.map(id => ({ id, ad: BEKCI_TR[id], n: karne[id].n, isabetPct: karne[id].sonuc.length ? Math.round(100 * karne[id].sonuc.reduce((p, q) => p + q, 0) / karne[id].sonuc.length) : null, soz: r2(agirlik(id)) })) });
  return { izle, oku, olc, status, kaydet, _karne: karne, _hukum: hukum, _bekleyen: bekleyen };
}
module.exports = { BEKCI, BEKCI_TR, bekciOylari, yarimHamle, createZirveBekcisi };
