'use strict';
// R2544.320 TOP6-MODEL ajanı (kullanıcı 16.12: "ekle deploy et"; marj: "50 dolar marj … ben marjı kaç seçersem o").
// Eğitilen model (GBM + CNN ortalaması; Claud-Work/harness/ml, ON-KAYIT-ML.md son sınavı geçen kurgu: ORT ÇİFT eşik %0,6)
// her saat başı SPARTACUS Top 12 (TOP6 + ADAY) içinden en yüksek puanlı TEK coin + yön seçer. Yürütme (sağlamlık testi,
// rapor 2026-12-16-TOP6-MODEL-VE-ILK20SN.md): stop %7, hedef %14, en çok 48 saat, 10x, en çok 2 lot, aynı coin ikinci kez yok.
// Veri: sıralama = canlı 24 sa ticker (çekirdeğin akışı) + saatlik kayıt; aday mumları/fonlama çekirdeğin hız sınırlı kanalından
// (imzasız GET). Model hesabı yerel Python yan servisinde (top6_model.py, ağ çağrısı yapmaz); özellik kodu eğitimle eşleşme
// testinden geçti (harness/ml/parite.py: 400 satır, 57 özellik %0,1 içinde, tahmin farkı < 1e-8).
// Bu modül emir VERMEZ: seçimi SPARTACUS openLot'a verir (JEV vetosu yok — kullanıcı onayı 16.12). Marj = kullanıcının rakamı.
const fs = require('fs'), path = require('path'), cp = require('child_process');

const HOUR = 3600e3;
const TOP6 = Object.freeze({
  surum: 'R2544.320', stopPct: 0.07, hedefPct: 0.14, sureMs: 48 * HOUR, maxLot: 2, kaldirac: 10, tasfiyePct: 0.075,
  esik: 0.006, maliyet: 0.003, minQv: 15e6, adayN: 12, minGecerli: 18,
  mumLimit: 1000, gecmisLimit: 199, gecmisSaat: 120, gecmisMinQv: 2e6, gecmisAraMs: 150, gecmisTekrarMs: 30 * 60e3, gecmisHataTekrarMs: 2 * 60e3,
  basGecikmeMs: 3000, girisPencereMs: 15 * 60e3, hesapTekrarMs: 60e3, hesapDeneme: 3,
  pyZamanAsimiMs: 120e3, tickerTazeMs: 5 * 60e3, bilgiYasMs: 6 * HOUR, otoDurdurN: 40, varsayilanMarj: 50,
  karneTut: 400, siraTut: 240
});
const finite = v => { const n = Number(v); return v !== null && v !== '' && Number.isFinite(n) ? n : null; };
const r4 = v => Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null;
const r2 = v => Number.isFinite(v) ? Math.round(v * 100) / 100 : null;

// Bir saatin sıralaması (eğitimdeki hazirla.py ile aynı tanım): geçerli = 24 sa hacim ≥ 15M ve r24 sonlu; sıra = r24 > 0 olanlar
// büyükten küçüğe ilk 12; en az 18 geçerli sembol yoksa sıralama yok. Genel: sıra 1/6/12'nin r24'ü, genişlik, ortanca, %10 üstü sayısı.
function siralaSaat(rows, { minQv = TOP6.minQv, adayN = TOP6.adayN, minGecerli = TOP6.minGecerli } = {}) {
  const gecerli = (Array.isArray(rows) ? rows : []).filter(r => r && Number.isFinite(r.r24) && Number.isFinite(r.qv24) && r.qv24 >= minQv);
  if (gecerli.length < minGecerli) return null;
  const poz = gecerli.filter(r => r.r24 > 0).sort((a, b) => b.r24 - a.r24 || (a.sym < b.sym ? -1 : 1));
  const top = poz.slice(0, adayN).map(r => r.sym);
  const v = gecerli.map(r => r.r24).sort((a, b) => a - b), m = v.length;
  const ortanca = m % 2 ? v[(m - 1) / 2] : (v[m / 2 - 1] + v[m / 2]) / 2;
  return {
    top, nval: m,
    genel: { r24_s1: poz[0]?.r24 ?? null, r24_s6: poz[5]?.r24 ?? null, r24_s12: poz[11]?.r24 ?? null,
      genislik: poz.length / m, ortanca_r24: ortanca, r24_10_sayi: gecerli.filter(r => r.r24 > 0.10).length },
    r24: Object.fromEntries(top.map((s, i) => [s, poz[i].r24]))
  };
}
// Ardışık saat sayısı (hazirla.py 'kosu'): saat h dahil geriye doğru sıra 1..lim olduğu sürece; kayıt yoksa zincir kopar.
function kosu(siralar, sym, h, lim, max = TOP6.siraTut) {
  let c = 0;
  for (let j = h; j > h - max; j--) {
    const top = siralar[j]?.top; if (!Array.isArray(top)) break;
    const r = top.indexOf(sym) + 1; if (r >= 1 && r <= lim) c++; else break;
  }
  return c;
}
const siraOf = (siralar, sym, j) => { const top = siralar[j]?.top; return Array.isArray(top) ? top.indexOf(sym) + 1 : 0; };

// Binance kline dizisi -> saat -> [o,h,l,c,qv,tb] (yalnız kapanmış: açılış saati ≤ sonSaat)
function mumHaritasi(k, sonSaat) {
  const m = new Map();
  for (const r of Array.isArray(k) ? k : []) {
    const h = Math.floor(Number(r?.[0]) / HOUR); if (!Number.isSafeInteger(h) || h > sonSaat) continue;
    const v = [r[1], r[2], r[3], r[4], r[7], r[10]].map(Number); if (v.every(Number.isFinite)) m.set(h, v);
  }
  return m;
}
// Mumlardan bir saatin r24 / qv24'ü (hazirla.py: r24 = C[t]/C[t-24]-1, qv24 = son 24 saat toplamı; eksik saat varsa geçersiz)
function mumR24(m, j) {
  const c = m.get(j)?.[3], c0 = m.get(j - 24)?.[3]; if (!(c > 0 && c0 > 0)) return null;
  let qv = 0; for (let i = j - 23; i <= j; i++) { const x = m.get(i); if (!x) return null; qv += x[4]; }
  return { r24: c / c0 - 1, qv24: qv };
}
// Karne karşılığı: aynı seçimin simülasyondaki sonucu (harness/ml/saglamlik.py simx ile aynı sıra; fonlama hariç).
// Giriş = (seçim saati + 1) açılışı; stop / hedef / tasfiye (açılış boşluğu) / 48. saatin kapanışı.
function simSonuc(m, side, girisSaat, { stp = TOP6.stopPct, hedef = TOP6.hedefPct, saat = TOP6.sureMs / HOUR, lq = TOP6.tasfiyePct } = {}) {
  const d = side === 'LONG' ? 1 : -1, P = m.get(girisSaat)?.[0];
  if (!(P > 0)) return null;
  const sp = P * (1 - d * stp), tp = P * (1 + d * hedef), lp = P * (1 - d * lq);
  let px = P, ek = 0, neden = 'SURE', tam = true;
  for (let k = 0; k < saat; k++) {
    const x = m.get(girisSaat + k); if (!x) { tam = false; break; }
    const [o, h, l, c] = x;
    const advOpen = d > 0 ? o <= lp : o >= lp, advExt = d > 0 ? l <= lp : h >= lp;
    const stOpen = d > 0 ? o <= sp : o >= sp, stExt = d > 0 ? l <= sp : h >= sp;
    if (k > 0 && advOpen) return { getiri: -0.10, net: -0.10 - TOP6.maliyet, neden: 'TASFIYE', saat: k, tam: true };
    if (k > 0 && stOpen) { px = o; ek = k; neden = 'STOP'; break; }
    if (stExt) { px = sp; ek = k; neden = 'STOP'; break; }
    if (advExt) return { getiri: -0.10, net: -0.10 - TOP6.maliyet, neden: 'TASFIYE', saat: k, tam: true };
    if ((d > 0 && h >= tp) || (d < 0 && l <= tp)) { px = tp; ek = k; neden = 'HEDEF'; break; }
    px = c; ek = k;
  }
  const getiri = d * (px / P - 1);
  return { getiri: r4(getiri), net: r4(getiri - TOP6.maliyet), neden, saat: ek, tam };
}

function createTop6Model({ kok = 'C:/JEV-Brain/top6-model', dataDir = null, tickerRows = () => [], clock = () => Date.now(), spawnFn = cp.spawn,
  log = () => {}, journal = () => {}, autoTimers = true, python = null, bekle = ms => new Promise(r => setTimeout(r, ms)) } = {}) {
  const file = dataDir ? path.join(dataDir, 'spartacus', 'top6-model.json') : null;
  const isDir = dataDir ? path.join(dataDir, 'spartacus', 'top6-model') : null;
  let restGet = null, timer = null, calisiyor = false, bilgi = { at: 0, map: new Map() }, sonGecmisAt = 0, sonGecmisHata = false;
  const bos = () => ({ surum: TOP6.surum, siralar: {}, son: null, bekleyen: null, gecmis: [], karne: [], durduruldu: null, sifirAt: 0,
    sayac: { hesap: 0, hata: 0, secim: 0, acilan: 0, engel: 0, gecmisDolum: 0 } });
  let st = bos();
  try { if (file) { const x = JSON.parse(fs.readFileSync(file, 'utf8')); if (x && typeof x === 'object' && x.siralar) st = { ...bos(), ...x, sayac: { ...bos().sayac, ...(x.sayac || {}) } }; } } catch {}
  function kaydet() {
    if (!file) return false;
    try {
      const ks = Object.keys(st.siralar).map(Number).sort((a, b) => a - b);
      for (const k of ks.slice(0, Math.max(0, ks.length - TOP6.siraTut))) delete st.siralar[k];
      if (st.karne.length > TOP6.karneTut) st.karne.splice(0, st.karne.length - TOP6.karneTut);
      if (st.gecmis.length > 48) st.gecmis.splice(0, st.gecmis.length - 48);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file + '.tmp', JSON.stringify(st)); fs.renameSync(file + '.tmp', file); return true;
    } catch { return false; }
  }
  function pythonYolu() {
    if (python) return python;
    try { const a = JSON.parse(fs.readFileSync(path.join(kok, 'ayar.json'), 'utf8')); if (a?.python) return a.python; } catch {}
    return 'python';
  }
  function bagla(o = {}) { if (typeof o.restGet === 'function') restGet = o.restGet; }

  async function semboller(now) {
    if (bilgi.map.size && now - bilgi.at < TOP6.bilgiYasMs) return bilgi.map;
    const ei = await restGet('/fapi/v1/exchangeInfo', {});
    const map = new Map();
    for (const s of Array.isArray(ei?.symbols) ? ei.symbols : []) {
      if (s?.status === 'TRADING' && s?.contractType === 'PERPETUAL' && s?.quoteAsset === 'USDT' && /^[A-Z0-9]{1,28}USDT$/.test(String(s.symbol)))
        map.set(s.symbol, { ilkSaat: Number.isFinite(Number(s.onboardDate)) ? Math.floor(Number(s.onboardDate) / HOUR) : null });
    }
    if (map.size) bilgi = { at: now, map };
    return bilgi.map;
  }
  function tazeTicker(now, sem) {
    return (tickerRows() || []).filter(x => x && sem.has(x.symbol) && now - (finite(x.updatedAt) ?? 0) <= TOP6.tickerTazeMs)
      .map(x => ({ sym: x.symbol, r24: finite(x.priceChangePercent) / 100, qv24: finite(x.quoteVolume) }));
  }
  function eksikSaatler(h) { const e = []; for (let j = h - TOP6.gecmisSaat; j < h; j++) if (!st.siralar[j]) e.push(j); return e; }

  // Başlangıç / kesinti sonrası: eksik saatlerin sıralaması mumlardan kurulur (bir kez; tüm Top adayı olabilecek semboller, 199 mum).
  async function gecmisDoldur(now, sem) {
    const h = Math.floor(now / HOUR) - 1, eksik = eksikSaatler(h);
    if (!eksik.length) return { ok: true, eksik: 0 };
    // R2544.323: başarısız doldurma (yeniden açılış sonrası mum hatası / ticker yok) 2 dk sonra yeniden denenir; 30 dk yalnız başarılı turdan sonra.
    if (now - sonGecmisAt < (sonGecmisHata ? TOP6.gecmisHataTekrarMs : TOP6.gecmisTekrarMs)) return { ok: false, eksik: eksik.length, neden: 'BEKLIYOR' };
    sonGecmisAt = now; sonGecmisHata = true;
    const adaylar = tazeTicker(now, sem).filter(r => r.qv24 >= TOP6.gecmisMinQv).map(r => r.sym);
    if (adaylar.length < TOP6.minGecerli) return { ok: false, eksik: eksik.length, neden: 'TICKER_YOK' };
    const veri = new Map(); let hata = 0;
    for (const s of adaylar) {
      try { veri.set(s, mumHaritasi(await restGet('/fapi/v1/klines', { symbol: s, interval: '1h', limit: String(TOP6.gecmisLimit) }), h)); hata = 0; }
      catch { if (++hata >= 3) return { ok: false, eksik: eksik.length, neden: 'MUM_HATASI' }; }
      await bekle(TOP6.gecmisAraMs);
    }
    let dolan = 0;
    for (const j of eksik) {
      const rows = []; for (const [s, m] of veri) { const x = mumR24(m, j); if (x) rows.push({ sym: s, ...x }); }
      const r = siralaSaat(rows); if (r) { st.siralar[j] = { top: r.top, kaynak: 'MUM' }; dolan++; }
    }
    sonGecmisHata = false;
    st.sayac.gecmisDolum += dolan; kaydet();
    journal('TOP6_MODEL_GECMIS', null, { sembol: adaylar.length, eksik: eksik.length, dolan });
    return { ok: true, eksik: eksik.length, dolan };
  }

  function pyCalistir(girdi) {
    return new Promise(resolve => {
      try { fs.mkdirSync(isDir, { recursive: true }); } catch {}
      const gf = path.join(isDir, 'girdi.json'), cf = path.join(isDir, 'cikti.json');
      try { fs.writeFileSync(gf, JSON.stringify(girdi)); try { fs.unlinkSync(cf); } catch {} } catch (e) { resolve({ ok: false, hata: 'GIRDI_YAZILAMADI' }); return; }
      let bitti = false, child = null;
      const son = r => { if (bitti) return; bitti = true; clearTimeout(zt); resolve(r); };
      const zt = setTimeout(() => { try { child?.kill(); } catch {} son({ ok: false, hata: 'PY_ZAMAN_ASIMI' }); }, TOP6.pyZamanAsimiMs);
      try {
        child = spawnFn(pythonYolu(), ['-I', '-X', 'utf8', path.join(kok, 'top6_model.py'), '--kok', kok, '--girdi', gf, '--cikti', cf],
          { cwd: kok, stdio: 'ignore', windowsHide: true });
      } catch (e) { son({ ok: false, hata: 'PY_BASLAMADI: ' + String(e?.message || e).slice(0, 80) }); return; }
      child.on?.('error', e => son({ ok: false, hata: 'PY_HATA: ' + String(e?.message || e).slice(0, 80) }));
      child.on?.('exit', () => { try { son(JSON.parse(fs.readFileSync(cf, 'utf8'))); } catch { son({ ok: false, hata: 'PY_CIKTI_YOK' }); } });
    });
  }

  // Saat başı hesap: sıralama (ticker) -> aday mumları + fonlama -> Python -> seçim.
  async function saatlik(now, sem) {
    const h = Math.floor(now / HOUR) - 1;
    const tick = tazeTicker(now, sem), sr = siralaSaat(tick);
    if (!sr) { st.son = { saat: h, at: now, durum: 'HATA', hata: 'SIRALAMA_YOK', deneme: (st.son?.saat === h ? st.son.deneme || 0 : 0) + 1 }; st.sayac.hata++; kaydet(); return st.son; }
    if (!st.siralar[h]) st.siralar[h] = { top: sr.top, kaynak: 'TICKER' };
    await gecmisDoldur(now, sem).catch(() => null);
    // R2544.323 (16.12 11:10 kurulum sonrası): sıra geçmişi (son 120 sa) eksikken model eğitimdeki özellikleri göremez
    // (top6_sure / top12_sure / sira_1once / sira_4once yanlış). O saat seçim yapılmaz; pencere içinde 1 dk'da bir yeniden denenir.
    const eksikOnce = eksikSaatler(h).length;
    if (eksikOnce > 0) {
      st.sayac.gecmisEksik = (st.sayac.gecmisEksik || 0) + 1;
      st.son = { saat: h, at: now, bittiAt: clock(), durum: 'GECMIS_EKSIK', hata: `SIRA GEÇMİŞİ EKSİK (${eksikOnce} sa): seçim yapılmadı, doldurma yeniden deneniyor`,
        deneme: (st.son?.saat === h ? st.son.deneme || 0 : 0) + 1, sureMs: null, eksikSira: eksikOnce, genel: sr.genel, adaylar: [], secim: null };
      if (st.gecmis[st.gecmis.length - 1]?.saat !== h || st.gecmis[st.gecmis.length - 1]?.durum !== 'GECMIS_EKSIK')
        st.gecmis.push({ saat: h, durum: 'GECMIS_EKSIK', secim: null, enIyi: null, hata: st.son.hata });
      kaydet();
      journal('TOP6_MODEL_SAAT', null, { saat: h, durum: 'GECMIS_EKSIK', eksikSira: eksikOnce });
      return st.son;
    }
    const adaylar = sr.top.map((s, i) => ({ sym: s, sira: i + 1, top6_sure: kosu(st.siralar, s, h, 6), top12_sure: kosu(st.siralar, s, h, 12),
      sira_1once: siraOf(st.siralar, s, h - 1), sira_4once: siraOf(st.siralar, s, h - 4), ilkSaat: sem.get(s)?.ilkSaat ?? null }));
    const istenen = [...new Set([...sr.top, 'BTCUSDT'])], mumlar = {}, fonlama = {};
    for (const s of istenen) {
      try {
        const k = await restGet('/fapi/v1/klines', { symbol: s, interval: '1h', limit: String(TOP6.mumLimit) });
        mumlar[s] = (Array.isArray(k) ? k : []).filter(r => Math.floor(Number(r?.[0]) / HOUR) <= h).map(r => [Number(r[0]), +r[1], +r[2], +r[3], +r[4], +r[7], +r[10]]);
      } catch {}
      try {
        const f = await restGet('/fapi/v1/fundingRate', { symbol: s, startTime: String((h - TOP6.mumLimit + 1) * HOUR), limit: '1000' });
        fonlama[s] = (Array.isArray(f) ? f : []).filter(x => Math.floor(Number(x?.fundingTime) / HOUR) <= h).map(x => [Number(x.fundingTime), Number(x.fundingRate)]);
      } catch { fonlama[s] = []; }
    }
    const eksikSira = eksikSaatler(h).length;
    const sonuc = await pyCalistir({ saat: h, T: TOP6.mumLimit, btc: 'BTCUSDT', adaylar, genel: sr.genel, mumlar, fonlama });
    st.sayac.hesap++;
    const kayit = { saat: h, at: now, bittiAt: clock(), durum: sonuc?.ok ? 'HAZIR' : 'HATA', hata: sonuc?.ok ? null : (sonuc?.hata || 'BILINMIYOR'),
      deneme: (st.son?.saat === h ? st.son.deneme || 0 : 0) + 1, sureMs: sonuc?.sureMs ?? null, eksikSira, genel: sr.genel,
      adaylar: sonuc?.ok ? (sonuc.adaylar || []).slice(0, 12).map(a => ({ sym: a.sym, sira: a.sira, side: a.side, puan: r4(a.puan), tahminL: r4(a.tahminL), tahminS: r4(a.tahminS), eksik: a.eksikOzellik })) : [],
      secim: sonuc?.ok && sonuc.secim ? { sym: sonuc.secim.sym, side: sonuc.secim.side, puan: r4(sonuc.secim.puan), sira: sonuc.secim.sira, gbm: r4(sonuc.secim.side === 'LONG' ? sonuc.secim.gbmL : sonuc.secim.gbmS),
        cnn: r4(sonuc.secim.side === 'LONG' ? sonuc.secim.cnnL : sonuc.secim.cnnS), modelFiyat: sonuc.secim.giris } : null };
    if (!sonuc?.ok) st.sayac.hata++;
    st.son = kayit;
    if (kayit.secim) {
      st.sayac.secim++;
      st.bekleyen = { ...kayit.secim, saat: h, girisSaat: h + 1, sonAt: (h + 1) * HOUR + TOP6.girisPencereMs, durum: 'BEKLIYOR' };
    }
    st.gecmis.push({ saat: h, durum: kayit.durum, secim: kayit.secim ? `${kayit.secim.sym} ${kayit.secim.side} %${(kayit.secim.puan * 100).toFixed(2)}` : null,
      enIyi: kayit.adaylar[0] ? `${kayit.adaylar[0].sym} ${kayit.adaylar[0].side} %${(kayit.adaylar[0].puan * 100).toFixed(2)}` : null, hata: kayit.hata });
    kaydet();
    journal('TOP6_MODEL_SAAT', kayit.secim?.sym || null, { saat: h, durum: kayit.durum, hata: kayit.hata, secim: kayit.secim, enIyi: kayit.adaylar.slice(0, 3), sureMs: kayit.sureMs, eksikSira });
    return kayit;
  }

  async function tick(now = clock()) {
    if (!restGet || calisiyor) return null;
    calisiyor = true;
    try {
      const sem = await semboller(now).catch(() => bilgi.map);
      if (!sem?.size) return null;
      const h = Math.floor(now / HOUR) - 1, gecen = now - (h + 1) * HOUR;
      const son = st.son?.saat === h ? st.son : null;
      const tekrar = son && ((son.durum === 'HATA' && son.deneme < TOP6.hesapDeneme) || son.durum === 'GECMIS_EKSIK') && now - son.at >= TOP6.hesapTekrarMs; // R2544.323
      if (gecen >= TOP6.basGecikmeMs && gecen < TOP6.girisPencereMs && (!son || tekrar)) return await saatlik(now, sem);
      if (!son || gecen >= TOP6.girisPencereMs) await gecmisDoldur(now, sem).catch(() => null); // saat dışında: eksik geçmişi doldur
      return null;
    } finally { calisiyor = false; }
  }

  // SPARTACUS'a: bu saatin seçimi (giriş penceresi içinde, işlenmemiş, oto durdurma yoksa)
  function secimAl(now = clock()) {
    const b = st.bekleyen;
    if (!b || b.durum !== 'BEKLIYOR' || st.durduruldu) return null;
    if (now >= b.sonAt) {
      b.durum = 'PENCERE_KACTI'; b.sonuc = { neden: b.sonNeden || 'PENCERE_KACTI' }; st.sayac.engel++;
      const g = st.gecmis.find(x => x.saat === b.saat); if (g) g.sonuc = 'PENCERE_KACTI' + (b.sonNeden ? ' (' + b.sonNeden + ')' : '');
      kaydet(); return null;
    }
    if (now < b.girisSaat * HOUR) return null;
    return { ...b };
  }
  function deneme(saat, neden) { const b = st.bekleyen; if (!b || b.saat !== saat) return false; b.deneme = (b.deneme || 0) + 1; b.sonNeden = neden || null; return true; }
  function isle(saat, sonuc = {}) {
    const b = st.bekleyen; if (!b || b.saat !== saat) return false;
    b.durum = sonuc.ok ? 'ACILDI' : 'ENGEL'; b.sonuc = sonuc.ok ? { id: sonuc.id ?? null } : { neden: sonuc.reason || sonuc.neden || 'BILINMIYOR' };
    b.islendiAt = clock(); if (sonuc.ok) st.sayac.acilan++; else st.sayac.engel++;
    const g = st.gecmis.find(x => x.saat === saat); if (g) g.sonuc = sonuc.ok ? 'ACILDI' : b.sonuc.neden;
    kaydet(); return true;
  }
  // Karne: canlı sonuç + aynı seçimin simülasyon karşılığı yan yana (sim, kapanıştan sonra saatlik mumlarla çözülür).
  function lotKapandi(rec = {}) {
    if (!rec.id || st.karne.some(x => x.id === rec.id)) return false;
    const notional = finite(rec.entry) * finite(rec.qty);
    st.karne.push({ id: rec.id, mode: rec.mode || null, sym: rec.sym, side: rec.side, saat: rec.saat ?? null, puan: rec.puan ?? null,
      girisAt: rec.entryAt || null, cikisAt: rec.exitAt || null, giris: rec.entry ?? null, modelFiyat: rec.modelFiyat ?? null, neden: rec.why || null,
      netUsd: finite(rec.netUsd), notional: r2(notional), netPct: notional > 0 && finite(rec.netUsd) !== null ? r4(finite(rec.netUsd) / notional) : null,
      marjUsd: finite(rec.marginQuote), sim: null, simDurum: 'BEKLIYOR' });
    otoDurdurDenetimi(); kaydet(); return true;
  }
  async function karneTick(now = clock()) {
    if (!restGet) return false;
    let degisti = false;
    for (const x of st.karne.filter(k => k.simDurum === 'BEKLIYOR' && Number.isSafeInteger(k.saat))) {
      const girisSaat = x.saat + 1, bitis = girisSaat + TOP6.sureMs / HOUR;
      if (Math.floor(now / HOUR) < Math.min(bitis, Math.floor(Date.parse(x.cikisAt || 0) / HOUR) + 1)) continue;
      let k = null; try { k = await restGet('/fapi/v1/klines', { symbol: x.sym, interval: '1h', startTime: String(girisSaat * HOUR), limit: '60' }); } catch {}
      if (!Array.isArray(k)) continue;
      const s = simSonuc(mumHaritasi(k, Math.floor(now / HOUR) - 1), x.side, girisSaat);
      if (!s || (!s.tam && Math.floor(now / HOUR) < bitis + 2)) continue;
      x.sim = s; x.simDurum = 'COZULDU'; x.simUsd = x.notional > 0 ? r2(s.net * x.notional) : null; degisti = true;
    }
    if (degisti) kaydet();
    return degisti;
  }
  function otoDurdurDenetimi() {
    if (st.durduruldu) return false;
    const d = st.karne.filter(x => Number.isFinite(x.netPct) && Date.parse(x.cikisAt || 0) > (st.sifirAt || 0));
    if (d.length < TOP6.otoDurdurN) return false;
    const ort = d.reduce((a, x) => a + x.netPct, 0) / d.length;
    if (ort >= 0) return false;
    st.durduruldu = { at: clock(), n: d.length, ortNetPct: r4(ort), neden: `${d.length} CANLI/TEST işlemde ortalama net getiri eksi` };
    journal('TOP6_MODEL_OTO_DURDU', null, st.durduruldu); log('TOP6-MODEL kendiliğinden durdu: ' + st.durduruldu.neden);
    return true;
  }
  function kapaliGordu() { // kullanıcı ajanı kapatıp açınca oto durdurma sıfırlanır (yeni 40 işlemlik pencere)
    if (!st.durduruldu) return false;
    st.durduruldu = null; st.sifirAt = clock(); kaydet(); return true;
  }
  function durum(now = clock()) {
    const h = Math.floor(now / HOUR) - 1, d = st.karne.filter(x => Number.isFinite(x.netUsd));
    const sum = (a, f) => a.reduce((s, x) => s + (f(x) || 0), 0), cs = d.filter(x => x.simDurum === 'COZULDU');
    const netler = d.map(x => x.netUsd).sort((a, b) => a - b);
    return {
      surum: TOP6.surum, kural: `Her saat başı Top 12'den en yüksek puanlı tek coin (puan > %${TOP6.esik * 100}); stop %${TOP6.stopPct * 100}, hedef %${TOP6.hedefPct * 100}, en çok ${TOP6.sureMs / HOUR} saat, ${TOP6.kaldirac}x, en çok ${TOP6.maxLot} lot`,
      python: pythonYolu(), modelKlasoru: kok, bagli: !!restGet, durduruldu: st.durduruldu, sifirAt: st.sifirAt || null,
      siraGecmisi: { saat: Object.keys(st.siralar).length, eksikSon120: eksikSaatler(h).length },
      son: st.son ? { ...st.son, adaylar: (st.son.adaylar || []).slice(0, 5) } : null, bekleyen: st.bekleyen, sayac: st.sayac,
      gecmis: st.gecmis.slice(-12).reverse(),
      karne: { n: d.length, netUsd: r2(sum(d, x => x.netUsd)), ortanca: netler.length ? r2(netler[Math.floor((netler.length - 1) / 2)]) : null,
        enIyiHaric: d.length > 1 ? r2(sum(d, x => x.netUsd) - netler[netler.length - 1]) : null,
        kazanan: d.filter(x => x.netUsd > 0).length, simCozulen: cs.length, simUsd: r2(sum(cs, x => x.simUsd)), gercekAyniIslemler: r2(sum(cs, x => x.netUsd)),
        son: st.karne.slice(-8).reverse().map(x => ({ sym: x.sym, side: x.side, mode: x.mode, neden: x.neden, netUsd: x.netUsd, netPct: x.netPct, sim: x.sim?.net ?? null, simNeden: x.sim?.neden ?? null, cikisAt: x.cikisAt })) },
      not: 'Karne: canlı sonuç ile aynı seçimin simülasyon sonucu yan yana (sim: saat açılışında giriş, stop/hedef/48 sa, %0,3 maliyet, fonlama hariç). 40 işlemde ortalama eksiyse ajan kendiliğinden durur; Office’te kapatıp açınca sıfırlanır.'
    };
  }
  function start() {
    if (!autoTimers || timer) return;
    timer = setInterval(() => { tick().then(() => karneTick()).catch(() => {}); }, 5000); timer.unref?.();
  }
  function stop() { if (timer) clearInterval(timer); timer = null; }
  return { bagla, tick, secimAl, deneme, isle, lotKapandi, karneTick, kapaliGordu, durum, start, stop, TOP6, _state: () => st };
}

module.exports = { createTop6Model, TOP6, siralaSaat, kosu, siraOf, mumHaritasi, mumR24, simSonuc };
