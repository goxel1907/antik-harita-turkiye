'use strict';
// R2544.325 ATEŞLEME AJANLARI — SPARTACUS'un altında üç ajan. Bütün USDT-M coinlerin canlı fiyat akışını (!ticker@arr, saniyede bir)
// 15 M $ / 24 sa hacim sınırını BEKLEMEDEN okur. 16.12 CLO: 14:40 0,0339 → 15:05 0,0574 (+%69) hareketi, coinin 24 sa hacmi 15 M'yi
// ancak 15:05'te geçtiği için sistem tarafından hiç görülmedi; ATEŞ ajanı ≈14:51'de ≈0,043'te görürdü.
//   KIVILCIM (ateşlenecek): 5 dk hacim, coinin 24 sa ortalama 5 dk hacminin ≥ 6 katı + 5 dk fiyat ≥ %2 + 5 dk hacim ≥ 0,3 M $
//                           → TAKİP (JEV'e gitmez; coinin akışı ısıtılır, ATEŞ gelirse gerekçeye "KIVILCIM x dk önce gördü" yazılır)
//   ATEŞ (ateşlendi):       10 dk fiyat ≥ %8 (ya da ≤ −%8) + 10 dk hacim ≥ 1,5 M $ → JEV'e gerekçeli işlem adayı
//   İKİNCİ DALGA (benzer):  son 3 sa içinde ATEŞ olmuş coin ilk hareketin %20–65'ini geri verdi, şimdi 5 dk ≥ %3 aynı yönde + 5 dk hacim
//                           ≥ 0,5 M $ → JEV'e gerekçeli işlem adayı (ateşlenen coinin aynı hareketi tekrarlaması)
// Hacim, 24 sa yuvarlanan toplamın farkından okunur (q_şimdi − q_önce): 24 sa önceki pencereden düşen hacim kadar eksik sayar (eksik = temkinli).
// Eşikler önceden sabit; kanıt değil. Her tespit gölge karnesine yazılır: tespit fiyatından 4 sa içinde lehte/aleyhte en uç %, ve coin 15 M
// sınırını geçip sistemin eski yoluyla görünür olduğunda fiyat ("kaç dk / % erken gördü").
const ATESLEME = Object.freeze({
  surum: 'R2544.326', ornekMs: 10e3, gecmisMs: 16 * 60e3, maxSembol: 900,
  kivilcim: { pencereMs: 5 * 60e3, hacimKat: 6, fiyat: 0.02, minHacim: 0.3e6 },
  ates: { pencereMs: 10 * 60e3, fiyat: 0.08, minHacim: 1.5e6 },
  dalga: { pencereMs: 5 * 60e3, fiyat: 0.03, minHacim: 0.5e6, geriMin: 0.20, geriMax: 0.65, hafizaMs: 3 * 3600e3 },
  tekrarMs: 20 * 60e3,      // aynı coin + ajan 20 dk'da bir kez tespit edilir
  kartMs: 20 * 60e3,        // Office kartında / takip listesinde kalma süresi
  tetikOmurMs: 120e3,       // JEV'e gidebilecek tetik ömrü (akış ısınırken her arena turunda yeniden denenir)
  bozulmaPay: 0.35,         // tetik fiyatından ters yönde stop mesafesinin %35'i kaçtıysa tetik bayat
  stopMin: 0.012, stopMax: 0.033, atrKat: 1.25, hedefR: 4, // arena 1 dk vurkaç ile aynı sınırlar; yapı daha uzaksa tavan (%3,3)
  gorunurHacim: 15e6,       // eski yolun (Top-3 / evren) hacim sınırı: "erken gördü" ölçümü için
  maxLot: 1, bakiyePay: 1.05,
  sonKeep: 24, karneKeep: 300, karneMs: 4 * 3600e3,
  // R2544.326 TOP 10 KARNESİ (kullanıcı 17.12: "ateşlemeye yakalanan coinlerin kaçı top 10'a girmiş, istatistik tut, Office'te göster").
  // Top 10 = SPARTACUS'un kendi listesi: 24 sa en çok yükselen, 24 sa hacim ≥ 15 M $ (canlı Top 3 ile aynı kural, ilk 10).
  // Her yakalanan coin ilk tespitten 24 sa izlenir; aynı coinin 24 sa içindeki tekrar tespitleri aynı kayda yazılır (coin başına sayım).
  top10: { n: 10, izleMs: 24 * 3600e3, siraMs: 10e3, keep: 400, girenKeep: 300 }
});
const AJAN_AD = { KIVILCIM: 'KIVILCIM', ATES: 'ATEŞ', IKINCI_DALGA: 'İKİNCİ DALGA' };
const fin = v => (typeof v === 'number' && Number.isFinite(v)) ? v : (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v)) ? Number(v) : null);
const r2 = v => Number.isFinite(v) ? Math.round(v * 100) / 100 : null;
const r4 = v => Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null;
const yuzde = v => (v >= 0 ? '+' : '−') + '%' + Math.abs(v * 100).toFixed(1).replace('.', ',');
const milyon = v => (v / 1e6).toFixed(2).replace('.', ',') + ' M $';

// Pencere başındaki örnek: yaşı ≥ pencerenin %90'ı olan en yeni örnek (yoksa null: geçmiş yetersiz, karar yok)
function pencereBasi(ornekler, now, pencereMs) {
  for (let i = ornekler.length - 1; i >= 0; i--) if (now - ornekler[i][0] >= pencereMs * 0.9) return ornekler[i];
  return null;
}

function createAteslemeDedektoru({ clock = () => Date.now() } = {}) {
  const semb = new Map();      // sym → { o: [[t, px, qv]], son: {ajan: at}, ates: {p0, tepe, dip, side, at, px} }
  const son = [];              // son tespitler (en yeni başta)
  const karne = [];            // gölge karne satırları
  let id = 0;
  // R2544.326 TOP 10 karnesi: kayit = yakalanan coin (24 sa bölüm), giren = Top 10'a yeni giren coinler (ters yön: önceden yakalandı mı)
  const T10 = ATESLEME.top10;
  const t10 = { kayit: [], giren: [], sira: new Map(), siraAt: 0, onceki: null, kirli: false };

  function tespitEkle(t) {
    son.unshift(t); if (son.length > ATESLEME.sonKeep) son.length = ATESLEME.sonKeep;
    karne.unshift({ id: t.id, ajan: t.ajan, sym: t.sym, side: t.side, at: t.at, px: t.px, qv24: t.qv24, lehteEnCok: 0, aleyhteEnCok: 0,
      gorunurAt: t.qv24 >= ATESLEME.gorunurHacim ? t.at : null, gorunurPx: t.qv24 >= ATESLEME.gorunurHacim ? t.px : null, bitti: false });
    if (karne.length > ATESLEME.karneKeep) karne.length = ATESLEME.karneKeep;
    try { top10Tespit(t); } catch {}
  }

  // Tespit anındaki sıra: son sıralama (≤ 60 sn) yoksa bilinmiyor (siraVar false); sıralamada yoksa null = listede değil
  // (24 sa düşüşte ya da hacim < 15 M $).
  function siraSimdi(sym, now) {
    const varMi = t10.siraAt > 0 && now - t10.siraAt <= 60e3;
    return { siraVar: varMi, sira: varMi ? (t10.sira.get(sym) ?? null) : null };
  }
  function top10Tespit(t) {
    const { siraVar, sira } = siraSimdi(t.sym, t.at);
    const zaten = sira !== null && sira <= T10.n;
    let k = t10.kayit.find(x => x.sym === t.sym && !x.bitti && t.at - x.ilkAt <= T10.izleMs);
    if (!k) {
      k = { sym: t.sym, ilkAt: t.at, ilkAjan: t.ajan, ilkSide: t.side, ilkPx: t.px, qv0: t.qv24, sira0: sira, siraVar, zaten,
        ajan: {}, tespitN: 0, girisAt: null, girisPx: null, girisSira: null, enIyiSira: sira, enIyiAt: sira !== null ? t.at : null, bitti: false };
      t10.kayit.unshift(k); if (t10.kayit.length > T10.keep) t10.kayit.length = T10.keep;
    }
    k.tespitN++;
    if (!k.ajan[t.ajan]) k.ajan[t.ajan] = { at: t.at, px: t.px, side: t.side, sira0: sira, siraVar, zaten, girisAt: null };
    t10.kirli = true;
  }

  // Canlı sıralama (ilk eleman 1. sıra): her 10 sn. Kayıtlarda Top 10'a giriş anı, giriş fiyatı, en iyi sıra; 24 sa dolunca bitti.
  // Ters yön: Top 10'a yeni giren coin (bir önceki sıralamada ilk 10'da değildi; aynı coin 24 sa'te bir sayılır) önceden yakalandı mı.
  // Açılıştaki ilk sıralama yalnız temeldir (sayılmaz): sistem yeniden başladığında listede olanlar "yeni giren" sayılmaz.
  function siraIsle(now, liste) {
    if (!Array.isArray(liste)) return false;
    if (t10.siraAt > 0 && now - t10.siraAt < T10.siraMs) return false;
    const sira = new Map();
    liste.forEach((x, i) => { const s = typeof x === 'string' ? x : x?.sym; if (s && !sira.has(s)) sira.set(s, i + 1); });
    t10.sira = sira; t10.siraAt = now;
    const fiyat = new Map(liste.filter(x => x && typeof x === 'object' && x.sym && x.px > 0).map(x => [x.sym, x.px]));
    for (const k of t10.kayit) {
      if (k.bitti) continue;
      if (now - k.ilkAt > T10.izleMs) { k.bitti = true; t10.kirli = true; continue; }
      const r = sira.get(k.sym) ?? null;
      if (r === null) continue;
      if (k.enIyiSira === null || r < k.enIyiSira) { k.enIyiSira = r; k.enIyiAt = now; t10.kirli = true; }
      if (r <= T10.n) {
        if (!k.zaten && k.girisAt === null) {
          k.girisAt = now; k.girisSira = r; t10.kirli = true;
          k.girisPx = fiyat.get(k.sym) ?? semb.get(k.sym)?.o?.at(-1)?.[1] ?? null;
        }
        for (const a of Object.values(k.ajan)) if (!a.zaten && a.girisAt === null && now >= a.at) { a.girisAt = now; t10.kirli = true; }
      }
    }
    const ilk = new Set([...sira.entries()].filter(([, r]) => r <= T10.n).map(([s]) => s));
    if (t10.onceki) {
      for (const s of ilk) {
        if (t10.onceki.has(s)) continue;
        if (t10.giren.some(g => g.sym === s && now - g.at < T10.izleMs)) continue;
        const k = t10.kayit.find(x => x.sym === s && x.ilkAt <= now && now - x.ilkAt <= T10.izleMs);
        t10.giren.unshift({ sym: s, at: now, sira: sira.get(s), yakalandi: !!k, ilkAjan: k?.ilkAjan ?? null, onceDk: k ? r2((now - k.ilkAt) / 60e3) : null });
        if (t10.giren.length > T10.girenKeep) t10.giren.length = T10.girenKeep;
        t10.kirli = true;
      }
    }
    t10.onceki = ilk;
    return true;
  }

  function top10Ozet(now = clock()) { return top10Karne(t10.kayit, t10.giren, now); }
  // Kalıcı kayıt (yeniden başlatmada istatistik kaybolmasın): yalnız kayıt ve giren listeleri; sıralama yeniden kurulur.
  function top10Disari() { t10.kirli = false; return { surum: ATESLEME.surum, at: clock(), kayit: t10.kayit, giren: t10.giren }; }
  function top10Iceri(o) {
    if (!o || typeof o !== 'object') return false;
    const ok = x => x && typeof x === 'object' && typeof x.sym === 'string' && Number.isFinite(x.ilkAt);
    const kayit = Array.isArray(o.kayit) ? o.kayit.filter(ok).slice(0, T10.keep) : [];
    const giren = Array.isArray(o.giren) ? o.giren.filter(g => g && typeof g.sym === 'string' && Number.isFinite(g.at)).slice(0, T10.girenKeep) : [];
    for (const k of kayit) { if (!k.ajan || typeof k.ajan !== 'object') k.ajan = {}; }
    t10.kayit.splice(0, t10.kayit.length, ...kayit); t10.giren.splice(0, t10.giren.length, ...giren);
    return true;
  }

  function karneGuncelle(sym, now, px, qv) {
    for (const k of karne) {
      if (k.sym !== sym || k.bitti) continue;
      if (now - k.at > ATESLEME.karneMs) { k.bitti = true; continue; }
      const d = k.side === 'LONG' ? 1 : -1, m = d * (px / k.px - 1);
      if (m > k.lehteEnCok) k.lehteEnCok = r4(m);
      if (m < k.aleyhteEnCok) k.aleyhteEnCok = r4(m);
      if (k.gorunurAt === null && qv >= ATESLEME.gorunurHacim) { k.gorunurAt = now; k.gorunurPx = px; }
    }
  }

  function besle(sym, now, px, qv, chg24 = null) {
    if (!(px > 0) || !Number.isFinite(qv) || !/^[A-Z0-9]{1,28}USDT$/.test(sym || '')) return null;
    let s = semb.get(sym);
    if (!s) {
      if (semb.size >= ATESLEME.maxSembol) return null;
      s = { o: [], son: {}, ates: null }; semb.set(sym, s);
    }
    // ATEŞ hafızası (İKİNCİ DALGA için) her fiyatta güncellenir: tepe ve tepe sonrası en derin geri çekilme
    if (s.ates) {
      const a = s.ates, d = a.side === 'LONG' ? 1 : -1;
      if (now - a.at > ATESLEME.dalga.hafizaMs) s.ates = null;
      else if (d * (px - a.tepe) > 0) { a.tepe = px; a.dip = px; }
      else if (d * (a.dip - px) > 0) a.dip = px;
    }
    karneGuncelle(sym, now, px, qv);
    const sonO = s.o[s.o.length - 1];
    if (sonO && now - sonO[0] < ATESLEME.ornekMs) return null;
    s.o.push([now, px, qv]);
    while (s.o.length && now - s.o[0][0] > ATESLEME.gecmisMs) s.o.shift();
    return degerlendir(sym, s, now, px, qv, chg24);
  }

  function degerlendir(sym, s, now, px, qv, chg24) {
    const yeni = [];
    const tekrarSerbest = ajan => !(s.son[ajan] && now - s.son[ajan] < ATESLEME.tekrarMs);
    const ort5 = qv > 0 ? qv / 288 : 0;
    const b5 = pencereBasi(s.o, now, ATESLEME.kivilcim.pencereMs), b10 = pencereBasi(s.o, now, ATESLEME.ates.pencereMs);
    const chg5 = b5 ? px / b5[1] - 1 : null, v5 = b5 ? Math.max(0, qv - b5[2]) : null;
    const chg10 = b10 ? px / b10[1] - 1 : null, v10 = b10 ? Math.max(0, qv - b10[2]) : null;
    const ortak = { sym, at: now, px, chg5: r4(chg5), chg10: r4(chg10), v5: v5 === null ? null : Math.round(v5), v10: v10 === null ? null : Math.round(v10),
      hacimKat: v5 !== null && ort5 > 0 ? r2(v5 / ort5) : null, qv24: Math.round(qv), chg24: fin(chg24) };
    const kivilcimOnce = () => {
      const t = s.son.KIVILCIM; return t && now - t <= 60 * 60e3 ? Math.round((now - t) / 60e3) : null;
    };
    // ATEŞ
    if (chg10 !== null && Math.abs(chg10) >= ATESLEME.ates.fiyat && v10 >= ATESLEME.ates.minHacim && tekrarSerbest('ATES')) {
      const side = chg10 > 0 ? 'LONG' : 'SHORT', kv = kivilcimOnce();
      const t = { ...ortak, id: 'AT' + (++id) + '-' + now, ajan: 'ATES', side,
        gerekceTr: `ATEŞ: ${sym.replace(/USDT$/, '')} 10 dk ${yuzde(chg10)}, 10 dk hacim ${milyon(v10)}` +
          (ortak.hacimKat !== null ? `, son 5 dk hacim 24 sa ortalamasının ${Math.round(ortak.hacimKat)} katı` : '') +
          (kv !== null ? `; KIVILCIM ${kv} dk önce gördü` : '') + (ortak.chg24 !== null ? `; 24 sa ${yuzde(ortak.chg24 / 100)}` : '') +
          (qv < ATESLEME.gorunurHacim ? ` (24 sa hacim ${milyon(qv)}: eski 15 M sınırı henüz görmüyor)` : '') };
      s.son.ATES = now; s.ates = { side, at: now, px, p0: b10[1], tepe: px, dip: px };
      tespitEkle(t); yeni.push(t);
    }
    // İKİNCİ DALGA: ateşlenmiş coinin geri çekilmeden sonra aynı yönde yeniden hızlanması
    if (s.ates && now - s.ates.at >= ATESLEME.ates.pencereMs && chg5 !== null && tekrarSerbest('IKINCI_DALGA')) {
      const a = s.ates, d = a.side === 'LONG' ? 1 : -1, hareket = d * (a.tepe - a.p0);
      const geri = hareket > 0 ? d * (a.tepe - a.dip) / hareket : 0;
      if (hareket > 0 && geri >= ATESLEME.dalga.geriMin && geri <= ATESLEME.dalga.geriMax && d * chg5 >= ATESLEME.dalga.fiyat && v5 >= ATESLEME.dalga.minHacim) {
        const t = { ...ortak, id: 'DG' + (++id) + '-' + now, ajan: 'IKINCI_DALGA', side: a.side, geriCekilme: r2(geri),
          gerekceTr: `İKİNCİ DALGA: ${sym.replace(/USDT$/, '')} ${Math.round((now - a.at) / 60e3)} dk önce ateşlendi (${a.side}), ilk hareketin %${Math.round(geri * 100)}'ini geri verdi, ` +
            `şimdi 5 dk ${yuzde(chg5)} aynı yönde, 5 dk hacim ${milyon(v5)}` };
        s.son.IKINCI_DALGA = now; tespitEkle(t); yeni.push(t);
      }
    }
    // KIVILCIM: hacim uyanışı (ATEŞ yoksa)
    if (!yeni.length && chg5 !== null && Math.abs(chg5) >= ATESLEME.kivilcim.fiyat && v5 >= ATESLEME.kivilcim.minHacim
        && ort5 > 0 && v5 >= ATESLEME.kivilcim.hacimKat * ort5 && tekrarSerbest('KIVILCIM')) {
      const t = { ...ortak, id: 'KV' + (++id) + '-' + now, ajan: 'KIVILCIM', side: chg5 > 0 ? 'LONG' : 'SHORT',
        gerekceTr: `KIVILCIM: ${sym.replace(/USDT$/, '')} 5 dk ${yuzde(chg5)}, 5 dk hacim ${milyon(v5)} (24 sa ortalamasının ${Math.round(v5 / ort5)} katı) — takip ediliyor` };
      s.son.KIVILCIM = now; tespitEkle(t); yeni.push(t);
    }
    return yeni.length ? yeni : null;
  }

  // JEV'e gidebilecek adaylar: ATEŞ / İKİNCİ DALGA, tetik ömrü içinde, en yeni önce
  function adaylar(now = clock()) {
    return son.filter(t => t.ajan !== 'KIVILCIM' && now - t.at <= ATESLEME.tetikOmurMs);
  }
  function durum(now = clock()) {
    const aktif = son.filter(t => now - t.at <= ATESLEME.kartMs);
    return { surum: ATESLEME.surum, izlenen: semb.size, aktif, son: son.slice(0, 12), karne: karneOzet(karne), top10: top10Ozet(now) };
  }
  return { besle, adaylar, durum, karneSatirlari: () => karne.slice(), siraIsle, top10Ozet, top10Disari, top10Iceri,
    top10Kirli: () => t10.kirli, _semb: semb, _t10: t10 };
}

// R2544.326 TOP 10 karnesi özeti. Sonucu belli = Top 10'a girdi ya da 24 sa doldu ve girmedi; oran yalnız sonucu belli olanlardan
// (zaten Top 10'da yakalananlar ayrı sayılır: "erken yakaladı" sayılmaz). Fiyat farkı: tespit fiyatından Top 10'a giriş fiyatına ham % (yön işaretsiz).
function top10Karne(kayit = [], giren = [], now = Date.now()) {
  const N = ATESLEME.top10.n;
  const ortanca = a => { const v = a.filter(Number.isFinite).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2; };
  const ozetle = rows => {
    const zaten = rows.filter(r => r.zaten), aday = rows.filter(r => !r.zaten);
    const girdi = aday.filter(r => r.girisAt !== null), girmedi = aday.filter(r => r.girisAt === null && r.bitti);
    const belli = girdi.length + girmedi.length;
    return { n: rows.length, zaten: zaten.length, girdi: girdi.length, girmedi: girmedi.length, izleniyor: aday.length - belli,
      oranPct: belli ? Math.round(1000 * girdi.length / belli) / 10 : null,
      girisDkOrtanca: r2(ortanca(girdi.map(r => (r.girisAt - r.at) / 60e3))),
      girisFiyatOrtanca: r4(ortanca(girdi.filter(r => r.px > 0 && r.girisPx > 0).map(r => r.girisPx / r.px - 1))),
      top3: rows.filter(r => r.enIyi !== null && r.enIyi <= 3).length };
  };
  const genelRows = kayit.map(k => ({ zaten: !!k.zaten, girisAt: k.girisAt ?? null, at: k.ilkAt, px: k.ilkPx, girisPx: k.girisPx ?? null, bitti: !!k.bitti || now - k.ilkAt > ATESLEME.top10.izleMs, enIyi: k.enIyiSira ?? null }));
  const byAjan = {};
  for (const a of ['KIVILCIM', 'ATES', 'IKINCI_DALGA']) {
    byAjan[a] = ozetle(kayit.filter(k => k.ajan?.[a]).map(k => { const x = k.ajan[a];
      return { zaten: !!x.zaten, girisAt: x.girisAt ?? null, at: x.at, px: x.px, girisPx: x.girisAt !== null ? (k.girisPx ?? null) : null, bitti: !!k.bitti || now - k.ilkAt > ATESLEME.top10.izleMs, enIyi: k.enIyiSira ?? null }; }));
  }
  const bySide = {};
  for (const s of ['LONG', 'SHORT']) bySide[s] = ozetle(genelRows.filter((r, i) => kayit[i].ilkSide === s));
  const yak = giren.filter(g => g.yakalandi);
  return {
    tanim: `Top ${N} = 24 sa en çok yükselen, 24 sa hacim ≥ ${ATESLEME.gorunurHacim / 1e6} M $ (SPARTACUS listesi); coin başına ilk tespitten ${ATESLEME.top10.izleMs / 3600e3} sa izlenir`,
    ilkAt: kayit.length ? Math.min(...kayit.map(k => k.ilkAt)) : null,
    genel: ozetle(genelRows), byAjan, bySide,
    kapsama: { giren: giren.length, yakalanan: yak.length, oranPct: giren.length ? Math.round(1000 * yak.length / giren.length) / 10 : null,
      onceDkOrtanca: r2(ortanca(yak.map(g => g.onceDk))) },
    son: kayit.slice(0, 10).map(k => ({ sym: k.sym, ilkAt: k.ilkAt, ilkAjan: k.ilkAjan, ilkSide: k.ilkSide, ajanlar: Object.keys(k.ajan || {}), tespitN: k.tespitN,
      sira0: k.sira0 ?? null, siraVar: k.siraVar !== false, zaten: !!k.zaten, girisAt: k.girisAt ?? null, girisDk: k.girisAt ? r2((k.girisAt - k.ilkAt) / 60e3) : null,
      girisSira: k.girisSira ?? null, enIyiSira: k.enIyiSira ?? null, fiyatFark: k.girisPx > 0 && k.ilkPx > 0 ? r4(k.girisPx / k.ilkPx - 1) : null,
      bitti: !!k.bitti || now - k.ilkAt > ATESLEME.top10.izleMs })),
    sonGiren: giren.slice(0, 8)
  };
}

// Karne özeti: ajan başına n, ortanca lehte/aleyhte en uç %, "eski yol gördüğünde" fiyatın tespit fiyatından ne kadar ilerde olduğu (erken görme kazancı)
function karneOzet(rows) {
  const out = {};
  const ortanca = a => { const v = a.filter(Number.isFinite).sort((x, y) => x - y); if (!v.length) return null; const m = v.length >> 1; return r4(v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2); };
  for (const ajan of ['KIVILCIM', 'ATES', 'IKINCI_DALGA']) {
    const R = rows.filter(r => r.ajan === ajan);
    const erken = R.filter(r => r.gorunurAt !== null && r.gorunurAt > r.at);
    out[ajan] = { n: R.length, biten: R.filter(r => r.bitti).length, lehteOrtanca: ortanca(R.map(r => r.lehteEnCok)), aleyhteOrtanca: ortanca(R.map(r => r.aleyhteEnCok)),
      erkenGorulen: erken.length, erkenDkOrtanca: ortanca(erken.map(r => (r.gorunurAt - r.at) / 60e3)),
      erkenFiyatOrtanca: ortanca(erken.map(r => (r.side === 'LONG' ? 1 : -1) * (r.gorunurPx / r.px - 1))) };
  }
  return out;
}

// JEV öncesi yeniden doğrulama: tetik ömrü içinde ve fiyat tetik fiyatından ters yönde stop mesafesinin %35'inden fazla kaçmadıysa taze.
function tetikTaze(sig, now, mid) {
  const t = sig?.atesleme;
  if(!['LONG','SHORT'].includes(sig?.side)||!Number.isFinite(mid)||!Number.isFinite(now)||
    !Number.isFinite(t?.px)||(t.side!=null&&t.side!==sig.side)||(t.sym!=null&&t.sym!==sig.sym)||t.ajan==='KIVILCIM')return null;
  if (!t || !(mid > 0) || !(t.px > 0) || !Number.isFinite(t.at) || now - t.at > ATESLEME.tetikOmurMs || now < t.at) return null;
  const d = sig.side === 'LONG' ? 1 : -1, ters = -d * (mid / t.px - 1);
  if (ters > ATESLEME.stopMax * ATESLEME.bozulmaPay) return null;
  return { ...sig, at: now, triggered: true };
}

// Plan: 1 dk yapısı (son 5 kapanmış mum ucu) + 1 dk ATR tabanı; yapı %3,3'ten uzaksa stop tavanda (%3,3) — ateşlenen coinde yapı çoğu zaman
// çok uzaktadır; kanıtsız. Hedef 4R (arena ile aynı); yönetim arena lotlarıyla aynı (kâr stopu / iz süren stop).
function planHesapla({ side, px, k1 = [] } = {}) {
  if ((side !== 'LONG' && side !== 'SHORT') || !(px > 0)) return { ok: false, neden: 'GECERSIZ' };
  const long = side === 'LONG', d = long ? 1 : -1;
  const kap = (Array.isArray(k1) ? k1 : []).filter(c => c && fin(c.low) > 0 && fin(c.high) > 0);
  const son5 = kap.slice(-5);
  let ham = null;
  if (son5.length >= 3) {
    const sinir = long ? Math.min(...son5.map(c => c.low)) * 0.9988 : Math.max(...son5.map(c => c.high)) * 1.0012;
    const r = d * (px - sinir) / px; if (r > 0) ham = r;
  }
  let atr = null;
  if (kap.length >= 15) {
    let s = 0; const a = kap.slice(-15);
    for (let i = 1; i < a.length; i++) s += Math.max(a[i].high - a[i].low, Math.abs(a[i].high - a[i - 1].close), Math.abs(a[i].low - a[i - 1].close));
    atr = s / (a.length - 1);
  }
  const atrTaban = atr > 0 ? (atr * ATESLEME.atrKat) / px : 0;
  let stopPct = Math.max(ham ?? 0, atrTaban, ATESLEME.stopMin), tavan = false;
  if (stopPct > ATESLEME.stopMax) { stopPct = ATESLEME.stopMax; tavan = true; }
  const stopPx = px * (1 - d * stopPct), targetPct = stopPct * ATESLEME.hedefR;
  return { ok: true, stopPct: r4(stopPct), stopPx, targetPct: r4(targetPct), targetPx: px * (1 + d * targetPct), tavan,
    stopBasis: tavan ? 'ATESLEME_STOP_TAVANI' : 'ATESLEME_1M_YAPI', yapiPct: ham === null ? null : r4(ham) };
}

module.exports = { ATESLEME, AJAN_AD, createAteslemeDedektoru, tetikTaze, planHesapla, karneOzet, pencereBasi, top10Karne };
