'use strict';
// R2544.366 ZİRVE EMRİ (kullanıcı 23.12: "zirve bekçilerine odaklan, artı olan değeri geliştir … tüm sistemi buna odakla, diğerlerini kapat").
// Eskiden bekçi zirve GEÇTİKTEN sonra bağırıyor, işlem piyasadan (pahalı ücret, geride kalmış fiyat) kapanıyordu.
// Artık satış emri işlem açılır açılmaz zirvenin olacağı yere konur ve ORADA BEKLER (yalnız-bekleyen GTX, yalnız azaltan, ucuz ücret):
//  • İlk zirve 2 dalga ileridir; pozisyonun bir kısmı orada kesin satılır.
//  • Kalan kısım bekçilerindir: "sürüyor" derlerse satış emri ileri taşınır, stop görülen en iyi kârın 1,5 dalga gerisinden gelip kârı kilitler.
//  • Bekçilerin payı yarımla başlar; kalanı taşımak para kazandırdıkça dörtte üçe çıkar, kaybettirdikçe dörtte bire iner (yalnız ileriye dönük gerçek sonuç).
//  • Bekçiler "zirve döndü" derse emir en iyi fiyata çekilir; 1,5 sn'de dolmazsa işlem piyasadan kapanır.
//  • Borsadaki stop hiç kaldırılmaz. Binance kuralı: pozisyonun tamamını kapatan stop, bekleyen azaltan emirden önceliklidir.
// Bu dosya yalnız sırayı yönetir; borsaya giden her adım `io` ile dışarıdan verilir. Emrin kaydı lotun içindedir (l.zirve): yeniden açılışta kaldığı yerden sürer.
const ZIRVE = Object.freeze({ surum: 'R2544.366', ilkKat: 2, adimKat: 1, enCokKat: 8, yakinKat: 0.75, izKat: 1.5, izAdimKat: 0.2, enAzKilitPct: 0.0012, pay: 0.5, payAz: 0.25, payCok: 0.75, payEnAz: 10, payPencere: 20, tepeKat: 1.5, sozMs: 2000,
  alMs: 1500, yoklaMs: 2000, kontrolMs: 150, uzatMs: 30000, enCokMs: 300000, tekrarMs: 300, enCokRed: 4, kilitAraMs: 1500 });
const AL_NEDEN = Object.freeze({ TEPE: 'ZIRVE_BEKCISI', SURE: 'SUPER_SURE', HEDEF: 'SUPER_HEDEF' });
const sayi = v => (typeof v === 'number' && Number.isFinite(v) ? v : null);

// Karar: { is: 'BEKLE' | 'TASI' | 'AL' | 'UZAT' }. curPct ve dalga aynı birimdedir (0,01 = %1).
// ilk: ilk zirvedeki satış doldu mu? Dolmadan emir ileri taşınmaz (yoksa eldeki kâr bırakılmış olur).
function zirveKarar({ kat, ilk = false, curPct, dalga, soz = null, now, acilis, sureSonu } = {}) {
  const d = sayi(dalga), c0 = sayi(curPct), n = sayi(now); if (!(d > 0) || c0 === null || n === null || sayi(kat) === null) return { is: 'BEKLE', neden: 'VERI_YOK' };
  const c = c0 / d, sa = sayi(soz?.at), taze = sa !== null && n - sa >= 0 && n - sa <= ZIRVE.sozMs, suruyor = taze && soz.durum === 'NEFES', tepe = taze && soz.durum === 'TEPE';
  if (tepe && c > 0 && (ilk || c >= ZIRVE.tepeKat)) return { is: 'AL', neden: 'TEPE' };
  if (ilk && suruyor && kat < ZIRVE.enCokKat && c >= kat - ZIRVE.yakinKat) return { is: 'TASI', kat: Math.min(ZIRVE.enCokKat, Math.max(kat + ZIRVE.adimKat, Math.ceil(c + ZIRVE.yakinKat))) };
  if (sayi(sureSonu) !== null && n >= sureSonu) return suruyor && c > 0 && n - acilis < ZIRVE.enCokMs ? { is: 'UZAT', sureSonu: n + ZIRVE.uzatMs } : { is: 'AL', neden: 'SURE' };
  return { is: 'BEKLE', neden: null };
}

// Bekçilerin payı: son taşımaların "ilk zirvede satsaydık" farkı (dolar). Az örnekte yarım kalır; tek uç sonuç payı büyütemez.
function zirvePay(farklar) {
  const a = (Array.isArray(farklar) ? farklar : []).filter(x => sayi(x) !== null).slice(-ZIRVE.payPencere); if (a.length < ZIRVE.payEnAz) return ZIRVE.pay;
  const t = a.reduce((x, y) => x + y, 0); return t < 0 ? ZIRVE.payAz : t - Math.max(...a) > 0 ? ZIRVE.payCok : ZIRVE.pay;
}
function createZirveEmri({ clock = () => Date.now(), io } = {}) {
  const mesgul = new Set(), say = { konuldu: 0, ilkZirve: 0, tasindi: 0, doldu: 0, tepedeAlindi: 0, sureAlindi: 0, uzatildi: 0, piyasadan: 0, red: 0, belirsiz: 0, hata: 0 };
  const bitti = r => !!r && ['FILLED', 'CANCELED', 'EXPIRED', 'EXPIRED_IN_MATCH', 'REJECTED'].includes(r.status);
  const adet = r => { const n = Number(r?.executedQty); return Number.isFinite(n) && n > 0 ? n : 0; };
  const kimlik = (z, r) => { if (r?.orderId != null) { const s = String(r.orderId); if (!z.ids.includes(s)) z.ids.push(s); } };
  const hedef = (l, kat) => l.entryPrice * (1 + (l.side === 'LONG' ? 1 : -1) * kat * l.zirve.dalga);
  const baslat = l => { const d = sayi(l?.superpoz?.dalgaBps); if (l.zirve || !(d > 0)) return l.zirve || null; return l.zirve = { surum: ZIRVE.surum, dalga: d / 1e4, kat: ZIRVE.ilkKat, pay: io.pay(), ilk: false, emir: null, ids: [], no: 0, tasima: 0, red: 0, dolan: 0, alAt: null, alNeden: null, kilitPct: 0, kilitAt: 0, bekle: 0, yokla: 0, vazgec: false }; };
  // Bu emirle satılacak miktar: ilk zirvede bekçi payı dışındaki kısım, sonra kalanın hepsi. Bölünemeyecek kadar küçükse hepsi satılır.
  const miktar = l => { const z = l.zirve; if (z.ilk || z.alAt !== null) return l.qty; const q = io.yuvarla(l, (l.qty + z.dolan) * (1 - z.pay) - z.dolan); return q > 0 && io.yuvarla(l, l.qty - q) > 0 ? q : l.qty; };
  // Kapanan emrin dolan kısmı lottan düşülür. Dönüş: işlem tamamen satıldıysa true.
  function isle(l, r) {
    const z = l.zirve, e = z.emir, ex = Math.min(adet(r), l.qty); kimlik(z, r); z.emir = null; if (!(ex > 0)) return false;
    z.dolan += ex; const kalan = io.yuvarla(l, l.qty - ex); if (!(kalan > 0)) return true; l.qty = kalan;
    if (!z.ilk && z.alAt === null && ex >= e.qty - 1e-9) { z.ilk = true; z.kat = ZIRVE.ilkKat + ZIRVE.adimKat; z.kilitAt = 0; say.ilkZirve++; } // ilk zirve satıldı: kalan bekçilerin
    return false;
  }
  // Emri siler. 'YOK' | 'TEMIZ' | 'DOLDU' (işlem zaten satılmış) | null (durum belirsiz; kayıt durur, sonra yine sorulur).
  async function sil(l) {
    const z = l?.zirve, e = z?.emir; if (!e) return 'YOK'; const r = await io.iptal(l, e).catch(() => null);
    if (z.emir !== e) return z.emir ? null : 'TEMIZ'; if (!r) { say.belirsiz++; return null; } const d = isle(l, r); io.kaydet(); return d ? 'DOLDU' : 'TEMIZ';
  }
  // Emir koyar. 'OK' | 'GECTI' (fiyat zaten orayı geçmiş) | 'RED' | 'KAPANDI'
  async function koy(l, fiyat) {
    const z = l.zirve, e = { cid: 'SPZ' + l.id + 'n' + (++z.no), fiyat, qty: miktar(l), at: clock() }; z.emir = e; z.yokla = clock(); if (!io.kaydet()) { z.emir = null; say.hata++; return 'RED'; }
    const r = await io.gonder(l, e).catch(() => null); kimlik(z, r);
    if (!io.acik(l)) { if (z.emir === e) await sil(l); return 'KAPANDI'; } // emir yoldayken işlem kapandı: emir sahipsiz kalmaz
    if (r?.red) { if (z.emir === e) z.emir = null; io.kaydet(); if (r.kod === -5022) return 'GECTI'; say.red++; z.red++; if (z.red >= ZIRVE.enCokRed) z.vazgec = true; return 'RED'; }
    if (!r) z.yokla = 0; else z.red = 0; say.konuldu++; return 'OK'; // cevap yoksa emir belirsizdir: hemen sorulur
  }
  const kapat = (l, why) => { say.piyasadan++; return io.kapat(l, why); };
  async function tur(l) {
    const z = baslat(l), now = clock(); if (!z) return null;
    if (z.emir && now - z.yokla >= ZIRVE.yoklaMs) {
      z.yokla = now; const e = z.emir, r = await io.sorgu(l, e).catch(() => null); if (!io.acik(l) || z.emir !== e) return null; kimlik(z, r);
      if (bitti(r)) { const tam = isle(l, r); io.kaydet(); if (tam) { say.doldu++; return io.bitir(l, 'ZIRVE_EMRI'); } if (r.status !== 'FILLED') { if (++z.red >= ZIRVE.enCokRed) z.vazgec = true; z.bekle = clock() + ZIRVE.tekrarMs; } }
    }
    if (z.vazgec) return null;
    if (z.alAt !== null) return z.emir && clock() - z.alAt < ZIRVE.alMs ? null : kapat(l, AL_NEDEN[z.alNeden]);
    const k = zirveKarar({ kat: z.kat, ilk: z.ilk, curPct: io.kar(l), dalga: z.dalga, soz: io.soz(l), now: clock(), acilis: l.openedAt, sureSonu: l.superpoz.sureSonu });
    if (k.is === 'AL') return al(l, k.neden);
    if (k.is === 'UZAT') { l.superpoz.sureSonu = k.sureSonu; say.uzatildi++; io.kaydet(); }
    let kat = z.kat;
    if (k.is === 'TASI') {
      const s = await sil(l); if (!io.acik(l)) return null; if (s === 'DOLDU') { say.doldu++; return io.bitir(l, 'ZIRVE_EMRI'); } if (s === null) return null;
      kat = z.kat = k.kat; z.tasima++; say.tasindi++; z.bekle = 0;
    } else if (z.emir && Math.abs(z.emir.qty - miktar(l)) > 1e-9) { const s = await sil(l); if (!io.acik(l)) return null; if (s === 'DOLDU') { say.doldu++; return io.bitir(l, 'ZIRVE_EMRI'); } if (s === null) return null; } // marj tamamlandıysa emir de büyür
    if (!z.emir && clock() >= z.bekle) {
      const c = await koy(l, io.fiyat(l, hedef(l, kat))); if (c === 'KAPANDI') return null;
      if (c === 'GECTI') { if (io.kar(l) >= kat * z.dalga * 0.98) return al(l, 'HEDEF'); z.bekle = clock() + ZIRVE.tekrarMs; } else if (c === 'RED') z.bekle = clock() + ZIRVE.tekrarMs;
    }
    if (z.ilk && io.acik(l)) { // stop en iyi kârın 1,5 dalga gerisinden gelir; yer dar ise 1,5 sn sonra yine denenir
      const p = Math.max(ZIRVE.enAzKilitPct, (io.enIyiKar(l) ?? 0) - ZIRVE.izKat * z.dalga), c = io.kar(l);
      if (p >= z.kilitPct + (z.kilitPct > 0 ? ZIRVE.izAdimKat * z.dalga : 0)) {
        if (c !== null && c <= p) return kapat(l, 'KAR_STOPU'); // fiyat kilit yerinin altına çoktan indi: eski uzak stop beklenmez
        if (clock() - z.kilitAt >= ZIRVE.kilitAraMs) { z.kilitAt = clock(); if (await io.kilit(l, l.entryPrice * (1 + (l.side === 'LONG' ? 1 : -1) * p))) z.kilitPct = p; }
      }
    }
    return null;
  }
  // Kalanı şimdi sat: önce en iyi fiyatta ucuz emir, 1,5 sn'de dolmazsa piyasadan.
  async function al(l, neden) {
    const z = l.zirve, s = await sil(l); if (!io.acik(l)) return null; if (s === 'DOLDU') { say.doldu++; return io.bitir(l, 'ZIRVE_EMRI'); }
    z.alNeden = neden; neden === 'SURE' ? say.sureAlindi++ : say.tepedeAlindi++; const p = s === null ? null : io.enIyi(l); z.alAt = clock();
    const c = p > 0 ? await koy(l, p) : null; return c === 'OK' || c === 'KAPANDI' ? null : kapat(l, AL_NEDEN[neden]);
  }
  async function yonet(l) {
    if (!l?.superpoz || mesgul.has(l.id) || io.mesgul?.(l)) return null; mesgul.add(l.id);
    try { return await tur(l); } catch (e) { say.hata++; throw e; } finally { mesgul.delete(l.id); }
  }
  return {
    yonet, sil, mesgul: id => mesgul.has(id),
    // Emri olan ve vazgeçilmemiş işlemde eski "hedefte piyasadan kapat" kuralı çalışmaz.
    yonetiyor: l => !!l?.superpoz?.zirve && l.zirve?.vazgec !== true,
    // Her gerçek işlem buraya gelir; fiyat emre değince dolum hemen sorulur.
    islem(l, px) { const e = l?.zirve?.emir; if (!e || !(px > 0) || !(l.side === 'LONG' ? px >= e.fiyat : px <= e.fiyat)) return false; const n = clock(); if (n - (l.zirve.dokunduAt ?? -Infinity) < ZIRVE.kontrolMs) return false; l.zirve.dokunduAt = n; l.zirve.yokla = 0; return true; },
    durum: () => ({ surum: ZIRVE.surum, ...say })
  };
}
module.exports = { ZIRVE, zirveKarar, zirvePay, createZirveEmri };
