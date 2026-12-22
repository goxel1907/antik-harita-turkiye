'use strict';
// R2544.361 ORDU KOMUTANI (kullanıcı 22.12: "sistemde aylardır ne kurduysak hepsini askerlere yükle ... ms'lerde karar versinler").
// 1) YENİÇERİLER: aylardır kurulup askeri olmayan her sistem burada bir askerdir (Alpha101, GTJA191, Qlib158, ZİRVE-5, İLK 3, İZ, BigBeluga, fiyat hareketi,
//    trader beyni, ateşleme, ROI avcı, TOP 6 modeli, vur-kaç) ve MERKEZ'in karnesiz 19 kuralı da tek tek askere çevrilmiştir.
// 2) KAPILAR: eskiden onaydan sonra girişi kesen kurallar da askerdir; önce ölçülür, sonra konuşur.
// 3) KOMUTAN: bütün askerlerin sözünü canlı isabetine göre tartar. İsabeti düşük olan ters okunur. Güçlü mutabakatta hücumu kendisi başlatır.
// Her oy önce yazılır, sonuç sonra canlı fiyattan gelir. LONG/SHORT aynadır. Verisi olmayan asker susar. Hiçbir karar ağ beklemez.
const { analyzePriceAction } = require('./price-action'), { fairValueGaps } = require('./fvg-lifecycle'), PA = require('./pa-core'), IND = require('./ind-info');
const Z5 = require('./zirve5'), T3 = require('./top3-hunter'), IZ = require('./iz'), TB = require('./trader-brain'), ROI = require('./roi-avci'), { burstEvidence } = require('./burst-scalp');

const YENICERI_TR = Object.freeze({
  M_DONUS: 'Merkez: fitil dönüşü', M_GERICEKILME: 'Merkez: geri çekilme', M_DENGESIZLIK: 'Merkez: akış dengesizliği', M_TUKENIS: 'Merkez: tükeniş', M_TASFIYE: 'Merkez: tasfiye', M_KIRILIM: 'Merkez: kırılım',
  M_IGNE: 'Merkez: iğne avı', M_VWAP: 'Merkez: VWAP', M_BUYUK_EMIR: 'Merkez: büyük emir', M_SIKISMA: 'Merkez: sıkışma', M_EMILIM: 'Merkez: emilim', K_MIKRO: 'Mikro kanat', K_YAPI: '7 zaman dilimi kanadı',
  A_TEMEL: 'Sepet temel 16', A_QLIB: 'Qlib158', A_ALPHA: 'Alpha101', A_GTJA: 'GTJA191',
  IZ_SUPURME: 'İz: stop avı', IZ_TASFIYE: 'İz: tasfiye bitti', IZ_BALINA: 'İz: balina', IZ_KALABALIK: 'İz: kalabalık', IZ_AKIS: 'İz: yeni para', IZ_DUVAR: 'İz: duvar',
  ZIRVE5: 'ZİRVE-5 alanı', I3_ERKEN: 'İlk 3 erken long', I3_TEPE: 'İlk 3 tepe short', I3_SOLMA: 'İlk 3 tepe solması', I3_HACIM: 'İlk 3 hacimli kırılım',
  B_ENGEL: 'BigBeluga hacim seviyesi', B_BLOK: 'BigBeluga order block', B_TREND: 'BigBeluga trend', B_PROFIL: 'BigBeluga regresyon profili',
  P_YAPI5: 'Yapı kırılımı 5 dk', P_YAPI15: 'Yapı kırılımı 15 dk', P_SINIR: 'Son 20 mum sınırı', P_BOSLUK: 'Fiyat boşluğu (FVG)', P_SUPURME: 'Likidite süpürmesi', P_HAVUZ: 'Likidite havuzu',
  T_SALINIM5: 'Trader beyni 5 dk', T_SALINIM15: 'Trader beyni 15 dk', T_IGNE: 'İğne izi', T_HACIM: 'Hacim bölgesi', T_IVME: 'Yer değiştirme',
  ATESLEME: 'Ateşleme ajanları', ROI_AVCI: 'ROI avcı', TOP6: 'TOP 6 modeli', VURKAC: 'Vur-kaç' });
const KAPI_TR = Object.freeze({ G_AKIS: 'Kurumsal akış kapısı', G_DUVAR: 'Giriş kalkanı', G_TUZAK: 'Mikro tuzak kapısı', G_TREND: 'Ters trend kapısı', G_FONLAMA: 'Fonlama kapısı', G_DEGER: 'Beklenen değer kapısı',
  V_ENGEL: 'Yakın karşı duvar', V_CEKILDI: 'Çekilen destek duvarı' });
const KOMUTAN_TR = Object.freeze({ GUCLU: 'Komutan (güçlü mutabakat)', HAFIF: 'Komutan (hafif mutabakat)' });
const ORDU = Object.freeze({ surum: 'R2544.361', onselP: 0.52, onselN: 50, sonN: 30, enCokSoz: 0.45, gucluNet: 0.35, hafifNet: 0.15, enAzOy: 12, sozP: 0.54, sozN: 40, sozEsik: 0.52, kapiN: 30, kapiMs: 60000, derinMs: 60000, derinAra: 5000, tazeMs: 6000 });
const n0 = v => (v !== null && v !== undefined && v !== '' && typeof v !== 'boolean' && Number.isFinite(Number(v))) ? Number(v) : null;
const kis = (x, a, b) => Math.min(b, Math.max(a, x)), r4 = v => Number.isFinite(v) ? Math.round(v * 1e4) / 1e4 : null, dizi = x => Array.isArray(x) ? x : [];
const M5 = 300000, HOUR = 3600000;
const kap = a => dizi(a).filter(c => c && [c.open, c.high, c.low, c.close, c.closeTime].every(Number.isFinite));
const satirdan = r => ({ openTime: +r[0], open: +r[1], high: +r[2], low: +r[3], close: +r[4], volume: +r[5], closeTime: +r[6], quoteVolume: +r[7] });
const ham = c => [c.openTime, c.open, c.high, c.low, c.close, c.volume, c.closeTime, c.quoteVolume ?? c.volume * (c.high + c.low + c.close) / 3, 0, 0, c.takerBuyQuote ?? 0]; // motor 9 alanı da ister

function createOrdu({ clock = () => Date.now(), derinOku = null, sistemOku = null } = {}) {
  const alan = new Map(), kapilar = new Map(); let derinDene = 0; const sayac = { agirHata: 0, derinHata: 0, agirMs: 0, agirEnUzunMs: 0 };
  const yer = sym => { let a = alan.get(sym); if (!a) { alan.set(sym, a = { is: {}, sonuc: {}, turev: [], roi: {}, derin: null }); if (alan.size > 16) alan.delete(alan.keys().next().value); } return a; };
  // Uzun geçmiş (5 dk × 400, 1 sa × 210, 15 dk × 200) coin başına bir kez arka planda okunur, sonra eldeki kapanmış mumlarla uzatılır. Hiçbir karar bunu beklemez.
  function derinUzat(a, frames, sym) {
    const now = clock();
    if (a.derin) for (const [tf, adim] of [['5m', M5], ['15m', 900000], ['1h', HOUR]]) {
      const d = a.derin[tf]; if (!d?.length) continue;
      for (const c of kap(frames?.[tf])) { const t = c.openTime ?? c.closeTime - adim + 1, son = d[d.length - 1]; if (t === son.openTime + adim && c.closeTime < now) { d.push({ ...c, openTime: t }); d.shift(); } else if (t === son.openTime) d[d.length - 1] = { ...son, ...c, openTime: t }; else if (t > son.openTime + adim) { a.derin = null; break; } }
      if (!a.derin) break;
    }
    if (a.derin || typeof derinOku !== 'function' || a.derinBekliyor || now - (a.derinAt || 0) < ORDU.derinMs || now - derinDene < ORDU.derinAra) return;
    derinDene = now; a.derinAt = now; a.derinBekliyor = true;
    Promise.resolve().then(() => derinOku(sym)).then(r => { if (!r) return; const t = clock(), o = {}; for (const tf of ['5m', '15m', '1h', '1d']) o[tf] = dizi(r[tf]).map(satirdan).filter(c => c.closeTime < t); if (o['5m'].length > 100) a.derin = o; turevGecmis(a, r.turev, t); }).catch(() => { sayac.derinHata++; }).finally(() => { a.derinBekliyor = false; });
  }
  const yon = (L, S) => Boolean(L) === Boolean(S) ? null : L ? 'LONG' : 'SHORT', ters = s => s === 'LONG' ? 'SHORT' : 'LONG', bull = s => /BULL|LONG|^UP/.test(String(s || '').toUpperCase()) ? 'LONG' : /BEAR|SHORT|^DOWN/.test(String(s || '').toUpperCase()) ? 'SHORT' : null;
  // Ağır işler yalnız yeni mum kapanınca bir kez hesaplanır; tur başına en çok bir iş yapılır, karar anında hiç yapılmaz.
  const ISLER = {
    yapi5: { tf: '5m', yap: (c, a) => { const p = analyzePriceAction(c), s = {}, e = p.events?.at(-1); if (e && c.at(-1).closeTime - e.confirmedAt <= 3 * M5) s.P_YAPI5 = bull(e.side); else s.P_YAPI5 = null;
      const d = p.prior20?.support?.event, u = p.prior20?.resistance?.event; s.P_SINIR = yon(d === 'WICK_RECLAIM' || u === 'CLOSE_CROSS_UP', u === 'WICK_REJECTION' || d === 'CLOSE_CROSS_DOWN'); return s; } },
    bosluk: { tf: '5m', yap: c => ({ _bosluk: fairValueGaps(c).filter(g => !g.filled).slice(-4) }) },
    yapi15: { tf: '15m', yap: c => { const e = analyzePriceAction(c).events?.at(-1); return { P_YAPI15: e && c.at(-1).closeTime - e.confirmedAt <= 2700000 ? bull(e.side) : null }; } },
    cekirdek: { tf: '15m', yap: c => { const x = PA.context(c, c.length - 1), son = k => k.some(q => q.barsAgo <= 3), u = x.liquidityAbove[0], d = x.liquidityBelow[0]; return { P_SUPURME: yon(son(x.sweepsOfLows), son(x.sweepsOfHighs)), P_HAVUZ: u && d ? yon(u.touches >= 2 && u.distPct < 1.5 && u.touches > d.touches, d.touches >= 2 && -d.distPct < 1.5 && d.touches > u.touches) : null }; } },
    beluga: { tf: '5m', yap: c => { const p = c.at(-1).close, k = IND.infoAt(c, 'LONG', p, p * 0.99), s = IND.infoAt(c, 'SHORT', p, p * 1.01); if (!k.ok || !s.ok) return {};
      const puan = x => (x.vdpm.backing ? 1 : 0) - (x.vdpm.strongObstacle2R ? 1 : 0), blok = x => (x.vwob.retest ? 1 : 0) + (x.vwob.behind ? 1 : 0) - (x.vwob.oppIn2R ? 1 : 0), prof = x => x.lrvp && x.lrvp.trendWith && x.lrvp.deltaWith;
      return { B_ENGEL: yon(puan(k) > puan(s), puan(s) > puan(k)), B_BLOK: yon(blok(k) > blok(s), blok(s) > blok(k)), B_TREND: k.lth ? yon(k.lth.trend === 'WITH', k.lth.trend === 'AGAINST') : undefined, B_PROFIL: k.lrvp ? yon(prof(k), prof(s)) : undefined }; } },
    trader5: { tf: '5m', yap: (c, a, t) => { const x = TB.chartReading(c.map(ham), '5m', { t }); if (!x) return {}; const g = x.wickHunts.filter(w => w.barsAgo <= 3).at(-1), m = x.momentum?.displacement;
      return { T_SALINIM5: bull(x.trend), T_IGNE: g ? (g.side === 'LOWER_WICK' ? 'LONG' : 'SHORT') : null, T_IVME: m && m.barsAgo <= 6 ? bull(m.dir) : null, _hacim: x.volumeProfile?.valueArea?.low && x.volumeProfile.valueArea.high ? { alt: x.volumeProfile.valueArea.low.price, ust: x.volumeProfile.valueArea.high.price } : null }; } },
    trader15: { tf: '15m', yap: (c, a, t) => { const x = TB.chartReading(c.map(ham), '15m', { t }); return x ? { T_SALINIM15: bull(x.trend) } : {}; } },
    zirve5: { tf: '15m', derin: true, yap: c => { if (c.length < 128) return {}; const vs = Z5.videoStates(c), n = c.length, z = vs.zones.filter(q => ['CONFIRMED', 'WAITING'].includes(q.video?.state)).at(-1); return { ZIRVE5: z && z.video.state === 'CONFIRMED' && n - 1 - z.video.confirmIndex <= 3 ? z.side : null, _z5: z && z.video.state === 'WAITING' ? { side: z.side, ust: z.top, alt: z.bottom } : null }; } },
    ilk3: { tf: '5m', derin: true, yap: (c, a) => { const k = c.map(x => [x.openTime, x.open, x.high, x.low, x.close, x.quoteVolume]), g = dizi(a.derin?.['1d']).map(ham), s = {};
      if (g.length >= 10) { const e = T3.earlyLongTrigger(k, t => T3.dailyLevels(g, t), () => ({ ok: true })); if (e.reason !== 'V2_5M_HISTORY_SHORT') s.I3_ERKEN = e.ok ? 'LONG' : null; }
      const t = T3.topShortTrigger(k); if (t.reason !== 'V2_5M_HISTORY_SHORT') s.I3_TEPE = t.ok ? 'SHORT' : null; return s; } },
    saat: { tf: '1h', derin: true, yap: c => { const f = T3.hourlyFeatures(c.map(x => [x.openTime, x.open, x.high, x.low, x.close, x.quoteVolume])); if (!f.ok) return {}; const u = T3.longSignal(f, { rank: 1, top10In7d: 99, btc24: -99 }), d = T3.shortSignal(f, { inTop3Within: true }); return { I3_HACIM: u.ok ? 'LONG' : null, I3_SOLMA: d.ok ? 'SHORT' : null }; } }
  };
  function agirIs(a, frames) {
    const now = clock();
    for (const [ad, is] of Object.entries(ISLER)) {
      const c = is.derin ? a.derin?.[is.tf] : kap(frames?.[is.tf]).filter(x => x.closeTime < now), son = c?.at(-1)?.closeTime; if (!son || c.length < 30 || a.is[ad] === son) continue;
      const t0 = performance.now(); try { a.sonuc[ad] = is.yap(c, a, now); } catch { sayac.agirHata++; a.sonuc[ad] = {}; } a.is[ad] = son;
      const ms = performance.now() - t0; sayac.agirMs = r4(ms); sayac.agirEnUzunMs = r4(Math.max(sayac.agirEnUzunMs, ms)); return ad;
    }
    return null;
  }
  // Türev verisinin son bir saati canlıda birikir; bir saatlik değişimler ancak en az 50 dakikalık kayıt varken konuşur.
  function turevKaydet(a, d) {
    const now = clock(), t = n0(d?.asOf) ?? now; if (!d || a.turev.at(-1)?.t === t || now - (a.turevAt || 0) < 15000) return; a.turevAt = now;
    a.turev.push({ t, oi: n0(d.oi?.current), bal: n0(d.topTraderPosLS), kal: n0(d.globalAccLS), al: n0(d.takerBuySellRatio) }); while (a.turev.length && now - a.turev[0].t > 75 * 60000) a.turev.shift();
  }
  // Son 75 dakikanın 5 dk'lık açık pozisyon / balina / kalabalık / alıcı oranı bir kez arkada okunur; İz askerleri açılıştan sonra bir saat susmaz.
  function turevGecmis(a, g, now) {
    if (!g) return; const m = new Map(), ilk = a.turev[0]?.t ?? Infinity;
    for (const [k, satirlar, alan] of [['oi', g.oi, 'sumOpenInterest'], ['bal', g.bal, 'longShortRatio'], ['kal', g.kal, 'longShortRatio'], ['al', g.al, 'buySellRatio']]) for (const x of dizi(satirlar)) { const t = n0(x?.timestamp), v = n0(x?.[alan]); if (t === null || v === null || t > now || t >= ilk || now - t > 75 * 60000) continue; const s = m.get(t) || { t, oi: null, bal: null, kal: null, al: null }; s[k] = v; m.set(t, s); }
    a.turev = [...[...m.values()].filter(x => x.oi !== null).sort((x, y) => x.t - y.t), ...a.turev];
  }
  function izOku(a, frames, snap, px, now) {
    const k5 = kap(frames?.['5m']); if (k5.length < 49) return null; const bas = a.turev.find(x => now - x.t <= 62 * 60000), son = a.turev.at(-1), var_ = bas && son && now - bas.t >= 50 * 60000, deg = (k) => var_ && bas[k] > 0 && son[k] > 0 ? (son[k] / bas[k] - 1) * 100 : null;
    const al = a.turev.map(x => x.al).filter(x => x > 0), l = snap?.observedLiquidations, d20b = n0(snap?.depth20BidNotional), d20a = n0(snap?.depth20AskNotional), lb = n0(snap?.localL2?.bidNotional) ?? d20b, la = n0(snap?.localL2?.askNotional) ?? d20a, b = k5.at(-1), o = k5.at(-2);
    return { price: px, band: 1.5, priceChg1hPct: (px / k5.at(-13).close - 1) * 100, lastBar: { up: b.close > b.open, newLow: b.low < o.low, newHigh: b.high > o.high }, oiChg1hPct: deg('oi'), whaleChg1hPct: deg('bal'), crowdChg1hPct: deg('kal'), crowdLS: son?.kal ?? null,
      takerRatio1h: al.length ? al.reduce((t, x) => t + x, 0) / al.length : null, fundingPct: a.fon ?? null, book: lb > 0 && la > 0 ? { imb2: (lb - la) / (lb + la) } : null, sweep: a.supur ?? null, liq1h: l && n0(l.longLiquidatedQuote) !== null ? { longQ: Math.round(l.longLiquidatedQuote), shortQ: Math.round(l.shortLiquidatedQuote || 0) } : null };
  }
  // Bir coinin bütün yeniçerileri. merkez / mikro / yapi: hilal-saldiri'nin hazır kanat sonuçları.
  function oku({ sym, snap = null, frames = null, deriv = null, merkez = null, mikro = null, yapi = null, karar = false } = {}) {
    const now = clock(), a = yer(sym), oy = {}, dolu = [], bid = n0(snap?.bid), ask = n0(snap?.ask); if (!(bid > 0) || !(ask >= bid)) return { oy, dolu };
    const px = (bid + ask) / 2, koy = (id, v) => { if (v === undefined) return; dolu.push(id); if (v === 'LONG' || v === 'SHORT') oy[id] = v; };
    turevKaydet(a, deriv); a.fon = n0(deriv?.funding?.ratePct); if (!karar) { derinUzat(a, frames, sym); agirIs(a, frames); }
    if (merkez) for (const ad of ['DONUS', 'GERICEKILME', 'DENGESIZLIK', 'TUKENIS', 'TASFIYE', 'KIRILIM', 'IGNE', 'VWAP', 'BUYUK_EMIR', 'SIKISMA', 'EMILIM']) { const g = merkez.aile?.[ad]; koy('M_' + ad, g > 0 ? 'LONG' : g < 0 ? 'SHORT' : null); }
    for (const [id, w] of [['K_MIKRO', mikro], ['K_YAPI', yapi]]) if (w?.p1R) koy(id, yon(w.p1R.LONG - w.p1R.SHORT >= 0.06, w.p1R.SHORT - w.p1R.LONG >= 0.06));
    for (const s of Object.values(a.sonuc)) for (const [id, v] of Object.entries(s)) if (id[0] !== '_') koy(id, v);
    const bos = a.sonuc.bosluk?._bosluk; if (bos) { const g = bos.find(x => px >= x.low && px <= x.high); koy('P_BOSLUK', g ? bull(g.side) : null); }
    const hb = a.sonuc.trader5?._hacim; if (hb) koy('T_HACIM', yon(px > hb.ust, px < hb.alt));
    const z = a.sonuc.zirve5?._z5; if (z && !oy.ZIRVE5 && px >= z.alt && px <= z.ust) oy.ZIRVE5 = z.side;
    try { if (frames?.['15m'] && a.supurIs !== a.is.cekirdek) { a.supurIs = a.is.cekirdek; a.supur = IZ.sweep(kap(frames['15m']).map(ham), now); } const r = izOku(a, frames, snap, px, now); if (r) { const f = new Map(IZ.fire(r).map(x => [x.name, x.forecast.direction]));
      koy('IZ_SUPURME', f.get('SUPURME') ?? null); if (r.oiChg1hPct !== null) for (const ad of ['TASFIYE', 'AKIS']) koy('IZ_' + ad, f.get(ad) ?? null); if (r.whaleChg1hPct !== null) koy('IZ_BALINA', f.get('BALINA') ?? null); if (r.fundingPct !== null && r.crowdLS !== null) koy('IZ_KALABALIK', f.get('KALABALIK') ?? null); if (r.book && r.takerRatio1h !== null) koy('IZ_DUVAR', f.get('DUVAR') ?? null); } } catch { sayac.agirHata++; }
    try { const L = burstEvidence(snap, 'LONG'), S = burstEvidence(snap, 'SHORT'), l = n0(L?.score), s = n0(S?.score); if (l !== null && s !== null && (l > 0 || s > 0)) koy('VURKAC', yon(l >= 0.55 && l - s >= 0.2, s >= 0.55 && s - l >= 0.2)); } catch { sayac.agirHata++; }
    if (!karar) try { const k1 = dizi(frames?.['1m']); if (k1.length >= 62) { const s = ROI.tetikDegerlendir(a.roi, { sym, now, mid: px, k1, k5: frames?.['5m'], snap }); a.roiYon = s.triggered ? { side: s.side, at: now } : a.roiYon; a.roiVar = true; } } catch { sayac.agirHata++; }
    if (a.roiVar) koy('ROI_AVCI', a.roiYon && now - a.roiYon.at <= 45000 ? a.roiYon.side : null);
    let s = null; try { s = typeof sistemOku === 'function' ? sistemOku(sym) : null; } catch { sayac.agirHata++; }
    if (s) { for (const [id, k] of [['A_TEMEL', 'temel'], ['A_QLIB', 'qlib'], ['A_ALPHA', 'alpha'], ['A_GTJA', 'gtja']]) { const v = n0(s.alfa?.[k]); if (v !== null) koy(id, yon(v >= 0.6, v <= -0.6)); } if (s.atesleme !== undefined) koy('ATESLEME', s.atesleme); if (s.top6 !== undefined) koy('TOP6', s.top6); }
    return { oy, dolu };
  }
  function kapiYaz(sym, ad, side) { if (!KAPI_TR[ad] || (side !== 'LONG' && side !== 'SHORT')) return; let m = kapilar.get(sym); if (!m) { kapilar.set(sym, m = {}); if (kapilar.size > 16) kapilar.delete(kapilar.keys().next().value); } m[ad] = { side: ters(side), at: clock() }; }
  const kapiOku = sym => { const m = kapilar.get(sym), now = clock(), oy = {}; for (const [k, v] of Object.entries(m || {})) if (now - v.at <= ORDU.kapiMs) oy[k] = v.side; return { oy, dolu: Object.keys(oy) }; };
  return { oku, kapiYaz, kapiOku, durum: () => ({ ...sayac, derin: [...alan].filter(([, a]) => a.derin).map(([s]) => s) }), _alan: alan };
}
// Askerin sözü: bütün ömrü ile son 120 sonucunun ortası, %52'lik başlangıç varsayımına çekilir. %50'nin altı eksi söz demektir: asker ters okunur.
function sozu(k, onsel = ORDU.onselP) {
  const s = dizi(k?.sonuc), n = n0(k?.n) ?? 0, d = n0(k?.dogru) ?? 0, omur = (d + onsel * ORDU.onselN) / (n + ORDU.onselN), son = (s.reduce((a, b) => a + b, 0) + onsel * ORDU.sonN) / (s.length + ORDU.sonN), p = kis((omur + son) / 2, 0.05, 0.95);
  return kis(Math.log(p / (1 - p)), -ORDU.enCokSoz, ORDU.enCokSoz);
}
// takimlar: [{ oy: {asker: yön}, karne: {asker: {n, dogru, sonuc}}, onsel }]
function hukum(takimlar) {
  let L = 0, S = 0, n = 0; const lehte = [];
  for (const t of dizi(takimlar)) for (const [id, side] of Object.entries(t?.oy || {})) { const w = sozu(t.karne?.[id], t.onsel); if (Math.abs(w) < 0.01) continue; n++; const y = w > 0 ? side : side === 'LONG' ? 'SHORT' : 'LONG'; if (y === 'LONG') L += Math.abs(w); else S += Math.abs(w); lehte.push([id, y, Math.abs(w), w < 0]); }
  const net = (L - S) / (L + S + 0.5), side = net > 0 ? 'LONG' : net < 0 ? 'SHORT' : null; lehte.sort((a, b) => b[2] - a[2]);
  const guclu = n >= ORDU.enAzOy && Math.abs(net) >= ORDU.gucluNet, hafif = !guclu && n >= ORDU.enAzOy && Math.abs(net) >= ORDU.hafifNet, yan = y => lehte.filter(x => x[1] === y).slice(0, 8).map(x => (x[3] ? '↺' : '') + x[0]);
  return { net: r4(net), side, n, guclu, hafif, L: r4(L), S: r4(S), destek: side ? yan(side) : [], itiraz: side ? yan(side === 'LONG' ? 'SHORT' : 'LONG') : [] };
}
// Komutanın kendi karnesi: güçlü hükümlerinin canlı isabeti. %54 / 40 sonuçluk başlangıç varsayımı ölçümle erir; %52'nin altına inerse hücum yetkisi düşer, eski karar yolu aynen sürer.
function komutanSozu(k) { const s = dizi(k?.sonuc), p = (s.reduce((a, b) => a + b, 0) + ORDU.sozP * ORDU.sozN) / (s.length + ORDU.sozN); const ham = s.length ? s.reduce((a, b) => a + b, 0) / s.length : null;
  return { p: r4(p), n: s.length, olculen: r4(ham), yetki: p >= ORDU.sozEsik, kapi: s.length >= ORDU.kapiN && ham >= ORDU.sozEsik }; } // kapi: eski kapıları aşma hakkı yalnız ölçülmüş isabetle kazanılır
module.exports = { ORDU, YENICERI_TR, KAPI_TR, KOMUTAN_TR, createOrdu, sozu, hukum, komutanSozu };
