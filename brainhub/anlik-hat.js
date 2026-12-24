'use strict';
// R2544.198 ANLIK HAT — GÖLGE ölçüm (para yok, EMİR YOLU YOK).
// Kullanıcı 30.11: "gerçek orada: koordine modeller, Goxel, veriler, JEV ne yapacak onu ölçmemiz lazım; diğerleri sadece varsayım olur";
// "1 sn, 5 sn, 10 sn, 1 dk; gecikmeye asla müsaade yok"; "top 10".
// Yapı: veri (Binance fiyat + işlem akışı, ilk 10 yükselen) -> Goxel (9 ekran, coin başına dakikada bir) -> JEV (lider, ~90 sn'de bir
// coin başına ön izin: LONG/SHORT/İKİSİ/YOK, 150 sn geçerli) -> yürütücü (250 ms'de bir; izin olan coinde koşul oluşunca HEMEN).
// Aynı sinyaller dört kapıyla AYNI ANDA ölçülür: KURAL (kapısız), GOXEL, JEV, JEV_GOXEL (koordineli). JEV cevap veremezse izin yok.
// Ücret: maker %0,02 (bekleyen emir, yalnız fiyat emrin İÇİNDEN geçerse dolar), taker %0,05 (stop / süre). İşlem tutarı 400 $.
const fs = require('fs'), path = require('path'), { createOrdu } = require('./anlik-ordu'), { safeLeverage, buildAnlikLesson } = require('./anlik-yurutucu'), top3Lib = require('./top3-hunter'), { createCikisLab } = require('./anlik-cikis-lab');

const ANLIK_VERSION = 'R2544.216-ANLIK';
const MAKER = 0.0002, TAKER = 0.0005, NOTIONAL = 400;
const VARIANTS = [
  { k: 'DONUS_MAKER_60S', sig: 'DONUS', entry: 'MAKER', side: 'LONG', tp: 0.004, sl: 0.004, max: 60e3, exp: 5e3 },
  { k: 'DONUS_TAKER_60S', sig: 'DONUS', entry: 'TAKER', side: 'LONG', tp: 0.004, sl: 0.004, max: 60e3 },
  { k: 'DONUS_MAKER_10S', sig: 'DONUS', entry: 'MAKER', side: 'LONG', tp: 0.002, sl: 0.003, max: 10e3, exp: 3e3 },
  { k: 'GERICEKILME_MAKER_60S', sig: 'GERICEKILME', entry: 'MAKER', side: 'LONG', tp: 0.004, sl: 0.004, max: 60e3, exp: 5e3 },
  { k: 'DENGESIZLIK_L_10S', sig: 'DENGESIZLIK', entry: 'MAKER', side: 'LONG', tp: 0.0015, sl: 0.002, max: 10e3, exp: 3e3 },
  { k: 'DENGESIZLIK_S_10S', sig: 'DENGESIZLIK', entry: 'MAKER', side: 'SHORT', tp: 0.0015, sl: 0.002, max: 10e3, exp: 3e3 },
  { k: 'DENGESIZLIK_L_60S', sig: 'DENGESIZLIK', entry: 'MAKER', side: 'LONG', tp: 0.003, sl: 0.0025, max: 60e3, exp: 5e3 },
  { k: 'TUKENIS_SAT_MAKER_60S', sig: 'TUKENIS', entry: 'MAKER', side: 'SHORT', tp: 0.004, sl: 0.004, max: 60e3, exp: 5e3 },
  // R2544.199 TASFİYE DALGASI DÖNÜŞÜ (kullanıcı 30.11 "yeni bir akıllı algoritma"): zorla kapatılan pozisyonların akışı bilgi değil zorunluluktur;
  // dalga durunca (son 2 sn yeni tasfiye yok) ters yöne bekleyen emirle girilir. Binance !forceOrder@arr (coin başına sn'de en çok 1 olay).
  { k: 'TASFIYE_DONUS_L_60S', sig: 'TASFIYE', entry: 'MAKER', side: 'LONG', tp: 0.004, sl: 0.004, max: 60e3, exp: 5e3 },
  { k: 'TASFIYE_DONUS_S_60S', sig: 'TASFIYE', entry: 'MAKER', side: 'SHORT', tp: 0.004, sl: 0.004, max: 60e3, exp: 5e3 },
];
// R2544.201 TERS (kullanıcı 30.11: "bu zararlar aslında fırsat, tam tersi para kazandırır; neden niçini bulmak önemli"): her sinyalin
// tam tersi AYNI ANDA ölçülür (aynı hedef/stop/süre, kendi gerçekçi dolumu ve ücreti). Tersi kendiliğinden kazanmaz: ücret iki yönde de ödenir.
const BASE = Object.fromEntries(VARIANTS.map(v => [v.k, v]));
for (const v of [...VARIANTS]) if (v.entry === 'MAKER') VARIANTS.push({ ...v, k: v.k + '_TERS', mirrorOf: v.k, side: v.side === 'LONG' ? 'SHORT' : 'LONG' });
const GATES = ['KURAL', 'GOXEL', 'JEV', 'JEV_GOXEL', 'KARNE', 'JEV_KARNE'];
// R2544.199 KARNE: bir sinyal türü (yön dahil) bu hattaki KENDİ son 30 kapısız işleminin ücret sonrası toplamı artıysa söz kazanır (en az 10 işlem);
// ileriye dönük, geçmiş veri yok. JEV_KARNE = lider izni + kazanılmış söz.
const KARNE = { minN: 10, last: 30 };
// R2544.204: JEV duayen planı 60 sn'de bir, 90 sn geçerli (taze plan; emir yolunda LLM beklenmez)
const DEFAULTS = { enabled: true, topN: 10, minQuoteVolume: 5e6, jevEverySec: 60, permitSec: 90, goxelEverySec: 60, warmSec: 300, cooldownSec: 60 };
// R2544.202 yürütücü: TEST ve CANLI anahtarı ayrı, ikisi de varsayılan KAPALI (kullanıcı açar). Marj kullanıcının rakamı; kaldıraç 10x..20x; en çok 5 lot.
// LIDER = ordunun SÖZ verdiği kurgu (seçimden önce ve SONRA artıda); JEV_LIDER = + o coin/yön için taze JEV izni. Varsayılan JEV_LIDER (koordineli).
// JEV_DUAYEN = JEV'in planı (son söz JEV): menüdeki çalışanı izle ya da şimdi gir. Varsayılan.
// R2544.210 (kullanıcı 01.12: "sağ taraf kârlı; sağ tarafı CANLI'da seçmek için ne yapacağız?"): BULGU = sağdaki sanal cüzdanın çalışanı
// (emilim tersi • hemen • 60 sn) doğrudan işler; JEV bu kapıda karar vermez, kaldıraç = varsayılan ayar.
// R2544.213 LIG = koltuk ligindeki 8 çalışanın işlemleri (koltuk sonrası sonuçla yer değişir); LISTE = JEV listesindeki kanıtlanmış 8 (yalnız gölge karşılaştırma).
const EXEC_GATES = ['JEV_DUAYEN', 'BULGU', 'LIG', 'KURAL', 'GOXEL', 'JEV', 'JEV_GOXEL', 'KARNE', 'JEV_KARNE', 'LIDER', 'JEV_LIDER'];
// R2544.208 (kullanıcı 01.12): kaldıraç en az 10x, en çok 25x, JEV seçer; 'leverage' = JEV seçmezse kullanılan varsayılan
const EXEC_DEFAULTS = { test: false, live: false, gate: 'JEV_DUAYEN', marginQuote: 15, maxPositions: 5, leverage: 10, maxLeverage: 25, autoLive: false, liveBy: null, autoLiveAt: null };
// R2544.203 OTO CANLI (kullanıcı 30.11: "tek tık ile CANLI'ya alacak şekilde; sonuçlar iyi olursa sen CANLI açacak gibi ayarlamış ol"):
// kullanıcının TEK TIKLIK ÖN ONAYI (exec.autoLive) varsa ve seçili kapının POLİTİKA GÖLGESİ (yürütücünün açacağı işlemlerin aynısı, gölgede, ücret
// sonrası) şu eşiklerin HEPSİNİ geçerse CANLI anahtarı kendiliğinden açılır: en az 60 işlem; toplam > 0; en iyi işlem hariç > 0; ilk yarı > 0 ve ikinci yarı > 0.
// Aynı kural tersinden: son 60 gölge işlem < 0 YA DA son 20 gerçek CANLI işlem < 0 -> CANLI kendiliğinden kapanır (yalnız OTO açtıysa; kullanıcının açtığına dokunmaz).
// Çalışma izni (arm) ve diğer hatlar kullanıcıdadır: OTO arm etmez, başka hatta dokunmaz. Eşikler baştan sabit.
const OTO = { minN: 60, offWindow: 60, realWindow: 20, keep: 2000 };
// R2544.205 SANAL CÜZDAN (kullanıcı 01.12: "150 dolar bakiye eklediğimi düşün; işlem alacakmış gibi al-sat yapsın; matrixte gerçek olmadan ölçelim").
// Her cüzdan 150 $ ile başlar; yürütücünün ayarıyla açar (marj × kaldıraç, en çok lot, coin başına 1, bakiye yetmezse girmez). Kâr/zarar = gölge işlemin
// ücret sonrası sonucu × (lot büyüklüğü / 400). Para yok, emir yok. BULGU cüzdanı 01.12 sabahki bulguyu (emilim tersi, hemen, 60 sn) ÖNCEDEN SABİTLER, ileriye ölçer.
const SANAL = { baslangic: 150, bulguId: 'EMILIM_L|TERS|OYN1|H2|60s|HEMEN', bulguNot: '01.12 09:30 sabah ölçümünde seçimden sonra 1848 işlem +593 $ (tek bulgu; aile bağlantılı). Bundan sonrası ileriye dönük.' };
function readExecConfig(raw) { const e = raw && typeof raw === 'object' ? raw : {}, n = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? x : d; };
  return { test: e.test === true, live: e.live === true, gate: EXEC_GATES.includes(e.gate) ? e.gate : EXEC_DEFAULTS.gate, marginQuote: n(e.marginQuote, 5, 1000, EXEC_DEFAULTS.marginQuote),
    maxPositions: Math.round(n(e.maxPositions, 1, 5, EXEC_DEFAULTS.maxPositions)), leverage: Math.round(n(e.leverage, 10, 25, EXEC_DEFAULTS.leverage)), maxLeverage: Math.round(n(e.maxLeverage, 10, 25, EXEC_DEFAULTS.maxLeverage)),
    autoLive: e.autoLive === true, liveBy: e.live === true && ['USER', 'OTO'].includes(e.liveBy) ? e.liveBy : null, autoLiveAt: e.autoLive === true && typeof e.autoLiveAt === 'string' ? e.autoLiveAt.slice(0, 30) : null }; }
const configFile = root => path.join(root, 'config', 'anlik.json');
function readConfig(root) {
  let raw = {}; try { raw = JSON.parse(fs.readFileSync(configFile(root), 'utf8').replace(/^﻿/, '')); } catch {}
  const n = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) && x >= lo && x <= hi ? x : d; };
  return { enabled: raw.enabled !== false, topN: n(raw.topN, 3, 20, DEFAULTS.topN), minQuoteVolume: n(raw.minQuoteVolume, 0, 1e10, DEFAULTS.minQuoteVolume),
    jevEverySec: n(raw.jevEverySec, 30, 900, DEFAULTS.jevEverySec), permitSec: n(raw.permitSec, 30, 1800, DEFAULTS.permitSec),
    goxelEverySec: n(raw.goxelEverySec, 30, 900, DEFAULTS.goxelEverySec), warmSec: n(raw.warmSec, 0, 900, DEFAULTS.warmSec), cooldownSec: n(raw.cooldownSec, 5, 600, DEFAULTS.cooldownSec),
    exec: readExecConfig(raw.exec) };
}
function writeConfig(root, patch) {
  const p = patch && typeof patch === 'object' ? patch : {}, cur = readConfig(root), next = { ...cur, ...p, exec: { ...cur.exec, ...(p.exec && typeof p.exec === 'object' ? p.exec : {}) } };
  fs.mkdirSync(path.dirname(configFile(root)), { recursive: true }); fs.writeFileSync(configFile(root), JSON.stringify(next, null, 2)); return readConfig(root);
}
const r4 = v => Number.isFinite(v) ? Number(v.toFixed(4)) : null;

function createAnlikLane({ root, clock = () => Date.now(), WebSocketImpl = globalThis.WebSocket, fetchImpl = globalThis.fetch, jevPreauth = null, goxelCheck = null, committeePreauth = null,
  journal = () => {}, log = () => {}, dataDir = null, autoTimers = true, executor = null, jevDuayen = null } = {}) {
  let cfg = readConfig(root);
  const S = new Map(), pend = new Map(), open = new Map(), cool = new Map(), perm = new Map(), gx = new Map();
  const stats = {}; for (const g of GATES) { stats[g] = {}; for (const v of VARIANTS) stats[g][v.k] = { n: 0, win: 0, gross: 0, fee: 0, net: 0, best: -Infinity, list: [], cancelled: 0 }; }
  const jevStats = { calls: 0, ok: 0, fail: 0, lastAt: null, lastError: null, lastDurationMs: null, lastAllowed: [], costUsd: 0, byKurul: 0, kurulFail: 0, kurulLastError: null };
  const brain = {}; // R2544.201 ANLIK BEYNİ: tür -> [{giriş koşulları, net}]
  // Neden: her koşul kendi ortancasından ikiye bölünür; iki yarı arasında ücret sonrası ortalama farkı. Ders yalnız iki yarıda da en az 8
  // işlem varsa ve fark belirginse (en az 0,5 $/işlem ve tüm türün ortalamasından büyük) sayılır. Tek düze çıkarım yok: kanıt değil, işaret.
  const BRAIN_MIN = 8, BRAIN_GAP = 0.5;
  // Önbellek: yalnız yeni işlem kapanınca (ya da beyin değişince) yeniden hesaplanır; Office yenilemesi 250 ms'lik yürütücüyü bekletmez.
  let nedCache = { key: null, v: null };
  function nedenler(limit = 3) { let key = 0; for (const k in brain) key += brain[k].length; key += '|' + Object.values(stats.KURAL).reduce((a, s) => a + s.n, 0);
    if (nedCache.key !== key) nedCache = { key, v: nedenlerHesap() };
    return Object.fromEntries(Object.entries(nedCache.v).map(([k, x]) => [k, { ...x, isaretler: x.isaretler.slice(0, limit) }])); }
  function nedenlerHesap(limit = 3) { const out = {}; for (const v of VARIANTS) { const rows = brain[v.k] || []; if (rows.length < 2 * BRAIN_MIN) continue;
      const keys = Object.keys(rows[0].f || {}).filter(k => k !== 'saat'), found = [];
      for (const k of keys) { const xs = rows.filter(r => r.f && Number.isFinite(Number(r.f[k])) && typeof r.f[k] !== 'boolean').map(r => ({ v: Number(r.f[k]), n: r.net }));
        const bools = rows.filter(r => r.f && typeof r.f[k] === 'boolean');
        let lo, hi, cut, kind;
        if (bools.length >= 2 * BRAIN_MIN) { lo = bools.filter(r => r.f[k] === false).map(r => r.net); hi = bools.filter(r => r.f[k] === true).map(r => r.net); cut = null; kind = 'evet/hayır'; }
        else if (xs.length >= 2 * BRAIN_MIN) { const s = xs.map(q => q.v).sort((a, b) => a - b); cut = s[Math.floor(s.length / 2)]; lo = xs.filter(q => q.v < cut).map(q => q.n); hi = xs.filter(q => q.v >= cut).map(q => q.n); kind = 'ortanca'; }
        else continue;
        if (lo.length < BRAIN_MIN || hi.length < BRAIN_MIN) continue; const m = a => a.reduce((p, q) => p + q, 0) / a.length, gap = m(hi) - m(lo);
        if (Math.abs(gap) < BRAIN_GAP) continue;
        found.push({ kosul: k, ayirma: kind, esik: cut === null ? null : r4(cut), dusukOrtUsd: r4(m(lo)), dusukN: lo.length, yuksekOrtUsd: r4(m(hi)), yuksekN: hi.length, farkUsd: r4(gap) }); }
      found.sort((a, b) => Math.abs(b.farkUsd) - Math.abs(a.farkUsd)); if (found.length) out[v.k] = { n: rows.length, ortUsd: r4(rows.reduce((p, q) => p + q.net, 0) / rows.length), isaretler: found.slice(0, limit) }; }
    return out; }
  let lastDersAt = 0, execOpened = 0;
  // R2544.212 GÖLGE HAFIZASI (JEV planları + Bulgu): ana beyin ders biçimi, 400 $ işlem ölçeği, en çok 2000; dakikada bir diske, 10 dakikada bir olay akışına özet
  const golgeFile = dataDir ? path.join(dataDir, 'anlik', 'anlik-golge-dersler.json') : null; let golgeDers = [], golgeSay = 0, golgeYeni = 0, golgeOzetAt = 0;
  if (golgeFile) try { const j = JSON.parse(fs.readFileSync(golgeFile, 'utf8')); if (Array.isArray(j)) golgeDers = j.slice(-2000); } catch {}
  function golgeKaydet(now = clock()) { if (golgeFile && golgeYeni) { try { fs.mkdirSync(path.dirname(golgeFile), { recursive: true }); fs.writeFileSync(golgeFile + '.tmp', JSON.stringify(golgeDers)); fs.renameSync(golgeFile + '.tmp', golgeFile); } catch {} }
    if (golgeYeni && now - golgeOzetAt >= 600e3) { golgeOzetAt = now; const son = golgeDers.slice(-golgeYeni), by = {}; for (const l of son) { const b = by[l.gate] || (by[l.gate] = { n: 0, win: 0, netUsd: 0 }); b.n++; if (l.verdict === 'WIN') b.win++; b.netUsd += Number(l.netPnl) || 0; }
      journal('ANLIK_GOLGE_DERS', null, { yeni: son.length, kapilar: Object.fromEntries(Object.entries(by).map(([g, b]) => [g, { n: b.n, kazananPct: Math.round(100 * b.win / b.n), netUsd: Number(b.netUsd.toFixed(2)) }])) }); golgeYeni = 0; } }
  // R2544.205 sanal cüzdanlar (disk: data/anlik/sanal-cuzdan.json; yeniden açılışta açık sanal lotlar kapanmış sayılmaz, serbest bırakılır)
  const walFile = dataDir ? path.join(dataDir, 'anlik', 'sanal-cuzdan.json') : null;
  const walDefs = [{ id: 'DUAYEN', ad: "JEV duayen — yürütücünün kapısı (şu an " + cfg.exec.gate + ')', match: i => i.policies.includes(cfg.exec.gate) },
    { id: 'BULGU', ad: 'Bulgu: emilim tersi • hemen • 60 sn (01.12 sabitlendi)', match: i => i.kid === SANAL.bulguId },
    { id: 'LIG', ad: 'Koltuk Ligi: 8 koltuk, koltuk sonrası sonuçla yer değişir', match: i => i.policies.includes('LIG') }]; // R2544.213
  const walNew = (id, now) => ({ id, start: SANAL.baslangic, realized: 0, fee: 0, n: 0, win: 0, peak: SANAL.baslangic, maxDD: 0, open: {}, skip: {}, last: [], series: [], kayitAt: now, yenidenAcilis: 0 });
  const wallets = {}; for (const d of walDefs) wallets[d.id] = walNew(d.id, clock());
  if (walFile) try { const j = JSON.parse(fs.readFileSync(walFile, 'utf8')); for (const d of walDefs) { const w = j?.w?.[d.id]; if (w && Number.isFinite(w.realized)) wallets[d.id] = { ...walNew(d.id, w.kayitAt || clock()), ...w, open: {}, yenidenAcilis: (w.yenidenAcilis || 0) + (Object.keys(w.open || {}).length ? 1 : 0) }; } } catch {}
  const walEq = w => w.start + w.realized, walUsed = w => Object.values(w.open).reduce((a, o) => a + o.margin, 0);
  function walOpen(info) { const took = [], c = cfg.exec; for (const d of walDefs) { if (!d.match(info)) continue; const w = wallets[d.id], sk = r => { w.skip[r] = (w.skip[r] || 0) + 1; };
      if (Object.keys(w.open).length >= c.maxPositions) { sk('LOT_SINIRI'); continue; } if (Object.values(w.open).some(o => o.sym === info.sym)) { sk('COIN_DOLU'); continue; }
      if (walEq(w) - walUsed(w) < c.marginQuote) { sk('BAKIYE_YETMEZ'); continue; }
      const lev = Number.isFinite(info.slPct) && info.slPct > 0 ? safeLeverage(d.id === 'DUAYEN' && Number.isFinite(info.leverage) ? info.leverage : c.leverage, info.slPct, c.maxLeverage) : c.leverage;
      if (!lev) { sk('STOP_TASFIYEYE_YAKIN'); continue; }
      w.open[info.key] = { sym: info.sym, side: info.side, kid: info.kid, margin: c.marginQuote, notional: c.marginQuote * lev, leverage: lev, at: info.at }; took.push(d.id); }
    return took; }
  function walClose(ids, key, net400, now) { for (const id of ids || []) { const w = wallets[id], o = w && w.open[key]; if (!o) continue; const pnl = net400 * o.notional / NOTIONAL;
      w.realized += pnl; w.n++; if (pnl > 0) w.win++; const eq = walEq(w); w.peak = Math.max(w.peak, eq); w.maxDD = Math.max(w.maxDD, w.peak - eq);
      w.last.push({ t: now, sym: o.sym, side: o.side, kid: o.kid, leverage: o.leverage, sec: Math.round((now - o.at) / 100) / 10, pnlUsd: r4(pnl), bakiye: r4(eq) }); if (w.last.length > 40) w.last.shift(); delete w.open[key]; } }
  function walSample(now = clock()) { for (const w of Object.values(wallets)) { w.series.push([now, r4(walEq(w))]); if (w.series.length > 1440) w.series.shift(); }
    if (walFile) try { fs.mkdirSync(path.dirname(walFile), { recursive: true }); fs.writeFileSync(walFile + '.tmp', JSON.stringify({ version: ANLIK_VERSION, savedAt: new Date(now).toISOString(), w: wallets, gercek })); fs.renameSync(walFile + '.tmp', walFile); } catch {} }
  function walStatus(now = clock()) { return { baslangicUsd: SANAL.baslangic, not: 'Gerçek değil: para yok, emir yok. Lot = marj × kaldıraç; kâr/zarar gölge işlemin ücret sonrası sonucundan ölçeklenir.', bulguNot: SANAL.bulguNot,
    cuzdanlar: walDefs.map(d => { const w = wallets[d.id], eq = walEq(w); return { id: d.id, ad: d.id === 'DUAYEN' ? 'Yürütücünün kapısı (şu an ' + cfg.exec.gate + ')' : d.ad, bakiyeUsd: r4(eq), netUsd: r4(w.realized), getiriPct: r4(100 * w.realized / w.start), islem: w.n, kazananPct: w.n ? Math.round(100 * w.win / w.n) : null,
      enBuyukDususUsd: r4(w.maxDD), kullanilanMarjUsd: r4(walUsed(w)), acik: Object.values(w.open).map(o => ({ sym: o.sym, side: o.side, kid: o.kid, leverage: o.leverage, sn: Math.round((now - o.at) / 1000), notionalUsd: o.notional })),
      atlanan: w.skip, son: w.last.slice(-12).reverse(), seri: w.series.slice(-240), baslangicAt: new Date(w.kayitAt).toISOString(), yenidenAcilis: w.yenidenAcilis }; }) }; }
  // R2544.214 GERÇEK CÜZDAN (kullanıcı 01.12 16:2x: "canlı bakiyeden hesaplamıyor; sağ taraf eski test bakiyesi"): CANLI'da Binance USDⓈ-M
  // bakiyesi ve ANLIK'ın GERÇEK işlemleri ayrı kartta. Başlangıç = CANLI'nın ilk görüldüğü andaki Binance bakiyesi (kalıcı; daha önceki gerçek işlemler
  // varsa onların sonucu çıkarılarak hesaplanır). İşlem sonucu ücret sonrası, Binance'in gerçekleşen kâr/zarar ve komisyonundan (yürütücü kaydı).
  // Kaynak: yürütücünün son işlemleri + R2544.212 ANLIK hafızası (yeniden başlatmada kaybolmaz). Sanal cüzdanlar karşılaştırma olarak kalır.
  const lessonFile = dataDir ? path.join(dataDir, 'anlik', 'anlik-dersler.json') : null; let gercek = null;
  const gerNew = (at, gate) => ({ basladi: at, baslangicUsd: null, baslangicNot: null, kapi: gate || null, canli: false, bakiyeUsd: null, bakiyeAt: null, n: 0, win: 0, netUsd: 0, ucretUsd: 0, islemler: [], seri: [] });
  const gerRow = r => ({ id: String(r.id), t: Number(r.t), sym: r.sym, side: r.side, why: r.why || null, sec: Number(r.sec) || 0, netUsd: Number(r.netUsd) || 0, feeUsd: Number(r.feeUsd) || 0, leverage: r.leverage ?? null, gate: r.gate || null });
  if (walFile) try { const g = JSON.parse(fs.readFileSync(walFile, 'utf8'))?.gercek; if (g && Number.isFinite(g.basladi)) gercek = { ...gerNew(g.basladi, g.kapi), ...g, islemler: Array.isArray(g.islemler) ? g.islemler : [], seri: Array.isArray(g.seri) ? g.seri.slice(-1440) : [] }; } catch {}
  function gerAdd(row) { if (!gercek || !row.id || !Number.isFinite(row.t) || row.t < gercek.basladi - 120e3 || gercek.islemler.some(x => x.id === row.id)) return false;
    gercek.islemler.push(row); gercek.islemler.sort((a, b) => a.t - b.t); gercek.n++; if (row.netUsd > 0) gercek.win++; gercek.netUsd += row.netUsd; gercek.ucretUsd += row.feeUsd;
    if (gercek.islemler.length > 300) gercek.islemler.splice(0, gercek.islemler.length - 300); return true; }
  function gerBackfill() { if (!lessonFile || !gercek) return; let a = []; try { a = JSON.parse(fs.readFileSync(lessonFile, 'utf8')); } catch { return; } if (!Array.isArray(a)) return;
    const rows = a.filter(l => l && l.mode === 'LIVE' && Number.isFinite(l.closedAt)).map(l => gerRow({ id: String(l.id).replace(/^anlik-/, ''), t: l.closedAt, sym: l.symbol, side: l.side, why: l.why, sec: l.sec, netUsd: l.netPnl, feeUsd: l.feeUsd, leverage: l.leverage, gate: l.gate }));
    if (!rows.length) return; gercek.basladi = Math.min(gercek.basladi, ...a.filter(l => l && l.mode === 'LIVE' && Number.isFinite(l.openedAt)).map(l => l.openedAt)); for (const r of rows) gerAdd(r); }
  function gerTick(now = clock(), ex = executor ? executor.status() : null) { if (!ex) return gercek;
    const liveOn = ex.mode === 'LIVE' && ex.enabled?.live === true && ex.armed === true, h = ex.hesap?.ok === true && ex.hesap.kip === 'LIVE' && Number.isFinite(Number(ex.hesap.wallet)) ? Number(ex.hesap.wallet) : null;
    if (!gercek && liveOn) { gercek = gerNew(now, ex.gate); gerBackfill(); }
    if (!gercek) return null; gercek.canli = liveOn; if (ex.gate) gercek.kapi = ex.gate;
    for (const r of ex.recent || []) if (r && r.mode === 'LIVE') gerAdd(gerRow({ ...r, t: Date.parse(r.exitAt) }));
    if (h !== null) { if (gercek.baslangicUsd === null) { /* Binance giriş komisyonunu lot açılınca keser: o an açık gerçek lotların giriş ücreti geri eklenir */
        const acikUcret = (ex.open || []).filter(l => l && l.mode === 'LIVE').reduce((s, l) => s + (Number(l.entry) * Number(l.qty) * TAKER || 0), 0);
        gercek.baslangicUsd = r4(h - gercek.netUsd + acikUcret); gercek.baslangicNot = gercek.n ? 'ilk bakiye okumasından, önceki gerçek işlemlerin sonucu çıkarılarak hesaplandı' : 'CANLI başladığında Binance bakiyesi'; }
      gercek.bakiyeUsd = h; gercek.bakiyeAt = now; }
    return gercek; }
  function gerSample(now = clock()) { const g = gerTick(now); if (g && g.bakiyeUsd !== null) { g.seri.push([now, r4(g.bakiyeUsd)]); if (g.seri.length > 1440) g.seri.splice(0, g.seri.length - 1440); } }
  function gerStatus(now = clock()) { const ex = executor ? executor.status() : null, g = gerTick(now, ex); if (!g) return null; const start = g.baslangicUsd;
    let e = start === null ? null : start + g.netUsd; const rows = g.islemler.map(x => ({ ...x })); for (let i = rows.length - 1; i >= 0; i--) { rows[i].bakiye = e === null ? null : r4(e); if (e !== null) e -= rows[i].netUsd; }
    let peak = start === null ? -Infinity : start, dd = 0; for (const x of rows) if (x.bakiye !== null) { peak = Math.max(peak, x.bakiye); dd = Math.max(dd, peak - x.bakiye); }
    const acik = (ex?.open || []).filter(l => l.mode === 'LIVE'), sk = Object.fromEntries(Object.entries(ex?.skips || {}).filter(([k]) => k !== 'ANLIK_GATE_NOT_SELECTED' && k !== 'ANLIK_EXEC_TEST_OFF'));
    return { id: 'GERCEK', canli: g.canli, kapi: g.kapi, bakiyeUsd: g.bakiyeUsd, bakiyeAt: g.bakiyeAt ? new Date(g.bakiyeAt).toISOString() : null, baslangicUsd: start, baslangicNot: g.baslangicNot,
      baslangicAt: new Date(g.basladi).toISOString(), netUsd: r4(g.netUsd), ucretUsd: r4(g.ucretUsd), getiriPct: start ? r4(100 * g.netUsd / start) : null, islem: g.n, kazananPct: g.n ? Math.round(100 * g.win / g.n) : null,
      farkUsd: start !== null && g.bakiyeUsd !== null ? r4(g.bakiyeUsd - start) : null, enBuyukDususUsd: r4(dd), kullanilanMarjUsd: r4(acik.length * (Number(ex?.marginQuote) || 0)),
      acik: acik.map(l => ({ sym: l.sym, side: l.side, leverage: l.leverage, sn: l.sec, pnlPct: l.pnlPct ?? null, bestPct: l.bestPct ?? null, stopPhase: l.stopPhase || null, lastJev: l.lastJev?.action || null })), atlanan: sk, son: rows.slice(-12).reverse().map(x => ({ t: x.t, sym: x.sym, side: x.side, sec: x.sec, why: x.why, pnlUsd: r4(x.netUsd), bakiye: x.bakiye })),
      seri: g.seri.slice(-240), not: 'Gerçek para. İşlem sonucu ücret sonrası (Binance). Para yatırma/çekme Binance bakiyesini değiştirir, işlem sonucunu değiştirmez.' }; }
  // R2544.215 laboratuvar durumu + ayar karşılaştırması: ideal sanal (sağdaki cüzdan) • gerçekçi model (SABIT) • gerçek CANLI (aynı lot ölçeği)
  function labStatus(now = clock()) { const lot = (Number(cfg.exec.marginQuote) || 15) * (Number(cfg.exec.leverage) || 10), s = lab.status(lot, now), w = wallets.BULGU, g = gercek, sb = (s.kurallar || []).find(r => r.kural === 'SABIT');
    return { ...s, kalibrasyon: { lotUsd: lot, idealSanal: w && w.n ? { n: w.n, islemBasiUsd: r4(w.realized / w.n) } : null, gercekciSabit: sb && sb.n ? { n: sb.n, islemBasiUsd: sb.islemBasiUsd } : null,
      gercekCanli: g && g.n ? { n: g.n, islemBasiUsd: r4(g.netUsd / g.n) } : null,
      not: 'İşlem başı, ücret sonrası, aynı lot büyüklüğünde. Gerçekçi model gerçek CANLI\'ya yakınsa laboratuvarın sonuçlarına güvenilir; uzaksa model daha da gerçekçi yapılmalı.' } }; }
  // R2544.204 JEV DUAYEN: coin başına plan (girme / çalışanı izle / şimdi gir), planların sonucu, JEV'in istediği kurul görüşleri
  const plan = new Map(), duayenRec = {}, duayenSym = {}, kurulGorus = new Map(); let lastMenu = [], lastPlans = [];
  // R2544.203 POLİTİKA GÖLGESİ: her kapı için yürütücünün açacağı işlemlerin gölge sonuçları (ücret sonrası, 400 $). Diske yazılır; kurulum sıfırlamaz.
  const policy = {}, polFile = dataDir ? path.join(dataDir, 'anlik', 'politika-karne.json') : null;
  if (polFile) try { const j = JSON.parse(fs.readFileSync(polFile, 'utf8')); for (const [g, a] of Object.entries(j?.policy || {})) if (Array.isArray(a)) policy[g] = a.filter(x => Array.isArray(x) && Number.isFinite(x[1])).slice(-OTO.keep); } catch {}
  const polPush = (g, net, now) => { const a = policy[g] || (policy[g] = []); a.push([now, Number(net.toFixed(4))]); if (a.length > OTO.keep) a.shift(); };
  const polSave = () => { if (!polFile) return; try { fs.mkdirSync(path.dirname(polFile), { recursive: true }); fs.writeFileSync(polFile + '.tmp', JSON.stringify({ version: ANLIK_VERSION, savedAt: new Date(clock()).toISOString(), policy })); fs.renameSync(polFile + '.tmp', polFile); } catch {} };
  function kanit(g) { const a = (policy[g] || []).map(x => x[1]), n = a.length, sum = a.reduce((p, q) => p + q, 0), best = n ? Math.max(...a) : 0, h = Math.floor(n / 2);
    const h1 = a.slice(0, h).reduce((p, q) => p + q, 0), h2 = a.slice(h).reduce((p, q) => p + q, 0), last = a.slice(-OTO.offWindow).reduce((p, q) => p + q, 0), exBest = sum - Math.max(0, best);
    return { gate: g, n, gerekenN: OTO.minN, netUsd: r4(sum), enIyiHaricUsd: r4(exBest), ilkYariUsd: r4(h1), ikinciYariUsd: r4(h2), son60Usd: r4(last),
      gecti: n >= OTO.minN && sum > 0 && exBest > 0 && h1 > 0 && h2 > 0 }; }
  function otoCanli(now = clock()) { const c = cfg.exec; if (!c.autoLive) return null; const k = kanit(c.gate);
    if (!c.live && k.gecti) { cfg = writeConfig(root, { exec: { live: true, liveBy: 'OTO' } }); journal('ANLIK_OTO_CANLI_ACILDI', null, { gate: c.gate, kanit: k }); log('ANLIK OTO CANLI AÇILDI ' + c.gate); return 'ACILDI'; }
    if (c.live && c.liveBy === 'OTO') { const real = executor ? ((executor.status() || {}).recent || []).filter(r => r.mode === 'LIVE').slice(0, OTO.realWindow) : [], realSum = real.reduce((p, r) => p + (Number(r.netUsd) || 0), 0);
      const realBad = real.length >= OTO.realWindow && realSum < 0, shadowBad = k.n >= OTO.offWindow && k.son60Usd < 0;
      if (realBad || shadowBad) { cfg = writeConfig(root, { exec: { live: false, liveBy: null } }); journal('ANLIK_OTO_CANLI_KAPANDI', null, { gate: c.gate, neden: realBad ? 'SON_20_GERCEK_EKSI' : 'SON_60_GOLGE_EKSI', kanit: k, gercekSon20Usd: r4(realSum) });
        log('ANLIK OTO CANLI KAPANDI ' + c.gate); return 'KAPANDI'; } }
    return null; }
  // R2544.202 ORDU: 1782 kurgu aynı veride; SÖZ sahibi kurgu (HEMEN/TEYİT girişli) açtığı AN yürütücüye gider (LIDER / JEV_LIDER kapısı)
  const permFresh = (sym, side, now) => { const p = perm.get(sym); return !!(p && now - p.at <= cfg.permitSec * 1000 && (side === 'LONG' ? p.long : p.short) === true); };
  // R2544.215 ÇIKIŞ LAB: Bulgu'nun her sinyali 7 çıkış kuralıyla gerçekçi yürütülür (gölge; emir yok). Ayrıntı anlik-cikis-lab.js.
  const lab = createCikisLab({ market: { get: s => S.get(s) }, clock, dataDir, journal });
  const ordu = createOrdu({ market: { get: s => S.get(s), signal: (sig, side, x, now) => signal({ sig, side }, x, now) }, clock, dataDir, journal, protectedIds: [SANAL.bulguId],
    onClose: (lot, net, now, x = {}) => { for (const g of lot.policy || []) polPush(g, net, now);
      // R2544.212 (kullanıcı 01.12: "bu da test değil mi, neden yazılmıyor?"): gölgenin ÖNEMLİ işlemleri (JEV'in planları + Bulgu) ana beyin biçiminde
      // ayrı GÖLGE hafızasına ders olarak yazılır (dakikada ~5 000 gölge işlemin hepsi değil: gerçek derslerin hafızasını silerdi).
      const dg = (lot.policy || []).find(g => g === 'JEV_DUAYEN' || g === 'BULGU'); if (dg) { try { golgeDers.push(buildAnlikLesson({ id: 'g' + lot.at.toString(36) + '-' + lot.sym + '-' + lot.k.id.length + '-' + golgeSay++, mode: 'GOLGE', sym: lot.sym, side: lot.k.side,
        variant: lot.k.id, gate: dg, entry: lot.entry, exit: x.exit ?? null, why: x.why || null, netUsd: Number(net.toFixed(4)), feeUsd: Number((x.fee || 0).toFixed(4)), marginQuote: 40, leverage: 10, slPct: lot.d,
        tpPx: lot.tp, openedAt: lot.at, closedAt: now, sec: Math.round((now - lot.at) / 100) / 10, facts: null }, top3Lib.buildLesson)); if (golgeDers.length > 2000) golgeDers.splice(0, golgeDers.length - 2000); golgeYeni++; } catch {} } if (lot.wallets && lot.wallets.length) walClose(lot.wallets, 'ORDU|' + lot.k.id + '|' + lot.sym, net, now);
      if (lot.duayen) { const r = duayenRec[lot.duayen] || (duayenRec[lot.duayen] = { n: 0, win: 0, net: 0 }); r.n++; r.net += net; if (net > 0) r.win++;
        const q = ((duayenSym[lot.sym] || (duayenSym[lot.sym] = {}))[lot.k.side] || (duayenSym[lot.sym][lot.k.side] = { n: 0, net: 0 })); q.n++; q.net += net; } },
    onOpen: (k, sym, lot, s) => { const pol = []; if (k.id === SANAL.bulguId) { try { lab.onSignal({ sym, side: k.side, d: lot.d, at: lot.at, kid: k.id }); } catch {} } // R2544.215
      if (k.id === SANAL.bulguId) pol.push('BULGU'); // R2544.210 sağdaki sanal cüzdanın çalışanı
      if (s.phase === 'SOZ' && k.giris !== 'BEKLE' && !k.jev) { pol.push('LIDER'); if (permFresh(sym, k.side, lot.at)) pol.push('JEV_LIDER'); } // politika: SÖZ sahibi + piyasa emirli
      if (k.giris !== 'BEKLE' && !k.jev) { if (ordu.isSeated(k.id)) pol.push('LIG'); if (ordu.inListe(k.id, lot.at)) pol.push('LISTE'); } // R2544.213 koltuk ligi / eski liste (gölge yarışı)
      const p = plan.get(sym); if (p && p.id === k.id && lot.at - p.at <= cfg.permitSec * 1000) { pol.push('JEV_DUAYEN'); p.used = (p.used || 0) + 1; lot.duayen = p.kind; } // R2544.204 JEV'in planı
      const planLev = p && p.id === k.id && lot.at - p.at <= cfg.permitSec * 1000 && Number.isFinite(p.leverage) ? p.leverage : null; // R2544.208 JEV'in kaldıracı
      lot.wallets = walOpen({ key: 'ORDU|' + k.id + '|' + sym, sym, side: k.side, kid: k.id, at: lot.at, policies: pol, slPct: lot.d, leverage: planLev }); // R2544.205 sanal cüzdan
      if (!pol.length) return; lot.policy = pol; const g = cfg.exec.gate;
      if (!executor || !lot.policy.includes(g)) return; const x = S.get(sym);
      try { executor.open({ key: 'ORDU|' + k.id + '|' + sym, sym, side: k.side, variant: k.id, gate: g, tpPct: lot.d * k.hedef, slPct: lot.d, maxMs: k.sure,
        px: x ? (k.side === 'LONG' ? x.ask : x.bid) : lot.entry, facts: facts(sym, k.side, lot.at), leverage: g === 'JEV_DUAYEN' ? planLev : null, profitManage: true }).then(r => { if (r && r.ok) execOpened++; }).catch(() => {}); } catch {} } });
  const series = [], recentTrades = [], recentDecisions = []; // R2544.200 Office kartı: kapı başına birikimli net (dakikalık), son işlemler, son izin kararları
  function sample(now = clock()) { const p = { t: now }; for (const g of GATES) { let n = 0; for (const v of VARIANTS) n += stats[g][v.k].net; p[g] = r4(n); } series.push(p); while (series.length > 360) series.shift(); return p; }
  const bySym = {}; // R2544.199 JEV karnesi: kapı -> coin -> yön -> {n, net, win}
  const symRec = (g, sym, side) => { const a = bySym[g] || (bySym[g] = {}), b = a[sym] || (a[sym] = {}); return b[side] || (b[side] = { n: 0, net: 0, win: 0 }); };
  const gxStats = { looks: 0, fail: 0, lastAt: null };
  const net = { reconnects: 0, gapMsMax: 0, lastBook: 0, lastTrade: 0, book: 0, trades: 0 };
  let top = [], want = [], bws = null, tws = null, timers = [], startedAt = null, running = false, jevBusy = false, gxBusy = false;
  const dir = dataDir ? path.join(dataDir, 'anlik') : null; if (dir) try { fs.mkdirSync(dir, { recursive: true }); } catch {}
  const st = s => { let x = S.get(s); if (!x) { x = { bid: 0, ask: 0, bq: 0, aq: 0, mids: [], trades: [], liq: [] }; S.set(s, x); } return x; };
  function onForce(d, now) { const o = d && d.o; if (!o || !S.has(o.s)) return; const x = st(o.s); net.liq = (net.liq || 0) + 1;
    x.liq.push({ t: now, side: o.S, usd: (+o.ap || +o.p) * (+o.z || +o.q) }); while (x.liq.length && now - x.liq[0].t > 120e3) x.liq.shift(); }

  function onBook(d, now) { const x = st(d.s); x.bid = +d.b; x.ask = +d.a; x.bq = +d.B; x.aq = +d.A; net.book++; net.gapMsMax = Math.max(net.gapMsMax, net.lastBook ? now - net.lastBook : 0); net.lastBook = now;
    try { executor?.onPrice?.(d.s, x.bid, x.ask, now); } catch {} // R2544.216 anlık kâr takibi
    const lm = x.mids[x.mids.length - 1], m = (x.bid + x.ask) / 2; if (lm && now - lm.t < 100) lm.m = m; else x.mids.push({ t: now, m }); // R2544.202: 100 ms'de bir örnek
    while (x.mids.length && now - x.mids[0].t > 600e3) x.mids.shift(); }
  function onMark(d, now) { const m = +d.p; if (!d.s || !(m > 0)) return; const x = st(d.s); x.mark = m; x.markAt = now; net.marks = (net.marks || 0) + 1; try { lab.onMark(d.s, m, now); } catch {} } // R2544.215
  function onAgg(d, now) { const x = st(d.s), p = +d.p; net.trades++; net.lastTrade = now; x.trades.push({ t: now, p, qv: p * (+d.q), sell: d.m === true }); while (x.trades.length && now - x.trades[0].t > 300e3) x.trades.shift(); onPrint(d.s, p, now); }
  const midAgo = (x, ms, now) => { for (let i = x.mids.length - 1; i >= 0; i--) if (now - x.mids[i].t >= ms) return x.mids[i].m; return null; };
  const flow = (x, from, to) => { let b = 0, s = 0; for (const t of x.trades) if (t.t >= from && t.t < to) { if (t.sell) s += t.qv; else b += t.qv; } return { b, s }; };
  const hi = (x, ms, now) => { let h = -Infinity; for (const m of x.mids) if (now - m.t <= ms) h = Math.max(h, m.m); return h; };
  const lo = (x, ms, now) => { let l = Infinity; for (let i = x.mids.length - 1; i >= 0 && now - x.mids[i].t <= ms; i--) l = Math.min(l, x.mids[i].m); return l; };
  const hiR = (x, ms, now) => { let h = -Infinity; for (let i = x.mids.length - 1; i >= 0 && now - x.mids[i].t <= ms; i--) h = Math.max(h, x.mids[i].m); return h; };

  function signal(v, x, now) {
    if (!(x.bid > 0 && x.ask > 0) || !x.mids.length || now - x.mids[0].t < cfg.warmSec * 1000) return false;
    const mid = (x.bid + x.ask) / 2, spread = x.ask / x.bid - 1;
    if (v.sig === 'DONUS') { const p20 = midAgo(x, 20e3, now); if (!p20 || mid / p20 - 1 > -0.006) return false; const f = flow(x, now - 20e3, now), base = flow(x, now - 300e3, now - 20e3); return f.s >= 3 * Math.max(base.s / 14, 1); }
    if (v.sig === 'GERICEKILME') { const p5 = midAgo(x, 300e3, now); if (!p5 || mid / p5 - 1 < 0.01 || mid > hi(x, 300e3, now) * (1 - 0.005)) return false; const f = flow(x, now - 10e3, now); return f.b >= 1.5 * Math.max(f.s, 1); }
    if (v.sig === 'DENGESIZLIK') { if (spread > 0.0005) return false; const f = flow(x, now - 5e3, now), bv = x.bq * x.bid, av = x.aq * x.ask;
      return v.side === 'LONG' ? (bv >= 3 * av && f.b >= 2 * Math.max(f.s, 1)) : (av >= 3 * bv && f.s >= 2 * Math.max(f.b, 1)); }
    if (v.sig === 'TASFIYE') { const want = v.side === 'LONG' ? 'SELL' : 'BUY'; // LONG tasfiyesi = zorla SATIŞ -> dönüşte AL
      const ev = x.liq.filter(l => l.side === want && now - l.t <= 10e3); if (ev.length < 2 || now - ev[ev.length - 1].t < 2000) return false;
      const p20 = midAgo(x, 20e3, now); if (!p20) return false; const ch = mid / p20 - 1; return v.side === 'LONG' ? ch <= -0.004 : ch >= 0.004; }
    // R2544.202 ORDU yeni sinyaller. KIRILIM: 60 sn'de %0,5+ hareket, 60 sn'nin zirvesinde/dibinde, son 10 sn akış 2 kat aynı yönde (trend takibi).
    if (v.sig === 'KIRILIM') { const p60 = midAgo(x, 60e3, now); if (!p60) return false; const ch = mid / p60 - 1, f = flow(x, now - 10e3, now);
      return v.side === 'LONG' ? (ch >= 0.005 && mid >= hiR(x, 60e3, now) && f.b >= 2 * Math.max(f.s, 1)) : (ch <= -0.005 && mid <= lo(x, 60e3, now) && f.s >= 2 * Math.max(f.b, 1)); }
    // IGNE: 5 sn'de %0,8+ ani hareket ve son 1 sn'de yeni uç yok -> dönüş (aşağı iğne AL, yukarı iğne SAT)
    if (v.sig === 'IGNE') { const p5 = midAgo(x, 5e3, now); if (!p5) return false; const ch5 = mid / p5 - 1;
      return v.side === 'LONG' ? (ch5 <= -0.008 && mid > lo(x, 1e3, now)) : (ch5 >= 0.008 && mid < hiR(x, 1e3, now)); }
    // VWAP: fiyat son 5 dk hacim ağırlıklı ortalamadan %0,6+ uzak ve son 5 sn akış dönmüş -> ortalamaya dönüş
    if (v.sig === 'VWAP') { let qv = 0, q = 0; for (const t of x.trades) if (now - t.t <= 300e3) { qv += t.qv; q += t.qv / t.p; } if (!(q > 0)) return false; const dev = mid / (qv / q) - 1, f = flow(x, now - 5e3, now);
      return v.side === 'LONG' ? (dev <= -0.006 && f.b >= f.s && f.b > 0) : (dev >= 0.006 && f.s >= f.b && f.s > 0); }
    // BUYUK_EMIR: son 2 sn'de tek işlem 5 dk ortalamasının 8 katı ve en az 5000 $; fiyat 10 sn'de %0,3'ten az kıpırdamış (kovalama yok) -> o yönde
    if (v.sig === 'BUYUK_EMIR') { let sum = 0, cnt = 0; for (const t of x.trades) if (now - t.t <= 300e3) { sum += t.qv; cnt++; } if (cnt < 50) return false; const avg = sum / cnt, p10 = midAgo(x, 10e3, now);
      if (!p10 || Math.abs(mid / p10 - 1) >= 0.003) return false; for (let i = x.trades.length - 1; i >= 0 && now - x.trades[i].t <= 2000; i--) { const t = x.trades[i];
        if (t.qv >= Math.max(5000, 8 * avg) && (v.side === 'LONG' ? !t.sell : t.sell)) return true; } return false; }
    // SIKISMA: 60 sn aralığı 5 dk aralığının üçte birinden dar; fiyat dar aralığın ucunda ve son 5 sn akış 1,5 kat o yönde -> kırılım
    if (v.sig === 'SIKISMA') { if (now - x.mids[0].t < 300e3) return false; const h60 = hiR(x, 60e3, now), l60 = lo(x, 60e3, now), h5 = hiR(x, 300e3, now), l5 = lo(x, 300e3, now);
      if (!(h5 > l5) || (h60 - l60) >= (h5 - l5) / 3) return false; const f = flow(x, now - 5e3, now);
      return v.side === 'LONG' ? (mid >= h60 && f.b >= 1.5 * Math.max(f.s, 1)) : (mid <= l60 && f.s >= 1.5 * Math.max(f.b, 1)); }
    // EMILIM: son 10 sn'de satış alışın 2 katı (en az 10 000 $) ama fiyat düşmemiş -> alıcı emiyor -> AL (tersi SAT)
    if (v.sig === 'EMILIM') { const p10 = midAgo(x, 10e3, now); if (!p10) return false; const ch = mid / p10 - 1, f = flow(x, now - 10e3, now);
      return v.side === 'LONG' ? (f.s >= 2 * Math.max(f.b, 1) && f.s >= 10000 && ch >= 0) : (f.b >= 2 * Math.max(f.s, 1) && f.b >= 10000 && ch <= 0); }
    if (v.sig === 'TUKENIS') { const p60 = midAgo(x, 60e3, now); if (!p60 || mid / p60 - 1 < 0.015) return false; const a = flow(x, now - 10e3, now), b = flow(x, now - 20e3, now - 10e3); return b.b > 0 && a.b < 0.5 * b.b; }
    return false;
  }
  // Kapılar: izin TAZE olmalı. JEV/Goxel cevap veremediyse izin yok (güvenli taraf) — bu da ölçülür.
  function gatePass(g, sym, side, now, vk) {
    if (g === 'KURAL') return true;
    const gOk = () => { const z = gx.get(sym); if (!z || now - z.at > cfg.goxelEverySec * 2000) return false; const r = side === 'LONG' ? z.L : z.S; return !!(r && r.checked === true && r.ok === true); };
    const jOk = () => { const p = perm.get(sym); if (!p || now - p.at > cfg.permitSec * 1000) return false; return side === 'LONG' ? p.long === true : p.short === true; };
    const kOk = () => { const s = stats.KURAL[vk]; if (!s || s.list.length < KARNE.minN) return false; return s.list.slice(-KARNE.last).reduce((a, b) => a + b, 0) > 0; };
    if (g === 'GOXEL') return gOk(); if (g === 'JEV') return jOk(); if (g === 'KARNE') return kOk(); if (g === 'JEV_KARNE') return jOk() && kOk(); return gOk() && jOk();
  }
  // R2544.201 ANLIK BEYNİ: her işlemin giriş anındaki koşulları; kapanınca sonuçla birlikte saklanır, "neden" buradan çıkar
  function facts(sym, side, now) { const x = S.get(sym); if (!x || !(x.bid > 0)) return null; const mid = (x.bid + x.ask) / 2, pc = ms => { const p = midAgo(x, ms, now); return p ? (mid / p - 1) * 100 : null; };
    const fr = ms => { const f = flow(x, now - ms, now), t = f.b + f.s; return t > 0 ? f.b / t : null; }, bv = x.bq * x.bid, av = x.aq * x.ask, z = gx.get(sym), gr = z ? (side === 'LONG' ? z.L : z.S) : null, p = perm.get(sym);
    let liq = 0; for (const l of x.liq) if (now - l.t <= 10e3) liq++;
    return { chg10s: r4(pc(10e3)), chg60s: r4(pc(60e3)), chg5m: r4(pc(300e3)), alisPay10s: r4(fr(10e3)), alisPay60s: r4(fr(60e3)), defterAlisPay: bv + av > 0 ? r4(bv / (bv + av)) : null,
      spreadBps: r4((x.ask / x.bid - 1) * 1e4), tasfiye10s: liq, goxelAleyhte: gr && Number.isFinite(gr.against) ? gr.against : null, jevIzni: p && now - p.at <= cfg.permitSec * 1000 ? (side === 'LONG' ? p.long : p.short) === true : null, saat: new Date(now).getUTCHours() }; }
  function openPos(g, v, sym, entry, feeIn, now, f = null) { const L = v.side === 'LONG';
    const ff = f || facts(sym, v.side, now);
    // R2544.202: seçilen kapı açtığı AN gerçek/kâğıt lot (beklemeden; yürütücü kendi kapılarını uygular: anahtar, arm, en çok 5, coin dolu)
    if (executor && g === cfg.exec.gate) { const x = S.get(sym); try { executor.open({ key: g + '|' + v.k + '|' + sym, sym, side: v.side, variant: v.k, gate: g, tpPct: v.tp, slPct: v.sl, maxMs: v.max,
      px: x ? (L ? x.ask : x.bid) : entry, facts: ff, profitManage: true }).then(r => { if (r && r.ok) execOpened++; }).catch(() => {}); } catch {} }
    const wl = g === cfg.exec.gate ? walOpen({ key: g + '|' + v.k + '|' + sym, sym, side: v.side, kid: v.k, at: now, policies: [g] }) : [];
    open.set(g + '|' + v.k + '|' + sym, { g, v, sym, entry, feeIn, at: now, f: ff, wallets: wl, tpPx: L ? entry * (1 + v.tp) : entry * (1 - v.tp), slPx: L ? entry * (1 - v.sl) : entry * (1 + v.sl) }); }
  function close(key, o, exit, feeOut, why, now) {
    const qty = NOTIONAL / o.entry, L = o.v.side === 'LONG', gross = L ? (exit - o.entry) * qty : (o.entry - exit) * qty, fee = o.feeIn * NOTIONAL + feeOut * exit * qty, n = gross - fee, s = stats[o.g][o.v.k];
    s.n++; if (n > 0) s.win++; s.gross += gross; s.fee += fee; s.net += n; s.best = Math.max(s.best, n); s.list.push(n); if (s.list.length > 5000) s.list.shift();
    { const r = symRec(o.g, o.sym, o.v.side); r.n++; r.net += n; if (n > 0) r.win++; }
    polPush(o.g, n, now); // R2544.203 politika gölgesi: bu kapı seçiliyse yürütücü bu işlemi açardı
    if (o.wallets && o.wallets.length) walClose(o.wallets, key, n, now); // R2544.205
    if (o.g === 'KURAL' && o.f) { const b = brain[o.v.k] || (brain[o.v.k] = []); b.push({ f: o.f, net: n }); if (b.length > 600) b.shift(); } // beyin: kapısız örnek (seçim etkisi yok)
    recentTrades.push({ t: now, g: o.g, k: o.v.k, sym: o.sym, side: o.v.side, sec: Math.round((now - o.at) / 100) / 10, why, netUsd: r4(n) }); while (recentTrades.length > 60) recentTrades.shift();
    if (dir) try { fs.appendFileSync(path.join(dir, 'islemler-' + new Date(now).toISOString().slice(0, 10) + '.jsonl'), JSON.stringify({ g: o.g, k: o.v.k, sym: o.sym, side: o.v.side, f: o.f || null, entryAt: new Date(o.at).toISOString(), exitAt: new Date(now).toISOString(), entry: o.entry, exit, why, grossUsd: r4(gross), feeUsd: r4(fee), netUsd: r4(n) }) + '\n'); } catch {}
    open.delete(key); cool.set(key, now);
  }
  function onPrint(sym, p, now) {
    try { ordu.onPrint(sym, p, now); } catch {}
    try { lab.onPrint(sym, p, now); } catch {}
    for (const [key, o] of [...pend]) { if (o.sym !== sym) continue; if ((o.v.side === 'LONG' && p < o.price) || (o.v.side === 'SHORT' && p > o.price)) { pend.delete(key); openPos(o.g, o.v, sym, o.price, MAKER, now, o.f); } }
    const x = S.get(sym);
    for (const [key, o] of [...open]) { if (o.sym !== sym) continue; const L = o.v.side === 'LONG';
      if (L ? p > o.tpPx : p < o.tpPx) close(key, o, o.tpPx, MAKER, 'HEDEF', now);
      else if (L ? p <= o.slPx : p >= o.slPx) close(key, o, L ? Math.min(x.bid || p, p) : Math.max(x.ask || p, p), TAKER, 'STOP', now); }
  }
  function tick(now = clock()) {
    for (const [key, o] of [...pend]) if (now >= o.exp) { pend.delete(key); stats[o.g][o.v.k].cancelled++; cool.set(key, now); }
    for (const [key, o] of [...open]) if (now - o.at >= o.v.max) { const x = S.get(o.sym); close(key, o, o.v.side === 'LONG' ? x.bid : x.ask, TAKER, 'SURE', now); }
    for (const sym of top) { const x = S.get(sym); if (!x) continue;
      for (const v of VARIANTS) { if (!signal(v.mirrorOf ? BASE[v.mirrorOf] : v, x, now)) continue; // TERS: sinyal aslınınki, yön ters
        for (const g of GATES) { const key = g + '|' + v.k + '|' + sym; if (open.has(key) || pend.has(key) || now - (cool.get(key) || 0) < cfg.cooldownSec * 1000) continue;
          if (!gatePass(g, sym, v.side, now, v.k)) continue;
          if (v.entry === 'TAKER') openPos(g, v, sym, v.side === 'LONG' ? x.ask : x.bid, TAKER, now);
          else pend.set(key, { g, v, sym, price: v.side === 'LONG' ? x.bid : x.ask, exp: now + v.exp, f: facts(sym, v.side, now) }); } } }
    try { lab.tick(now); } catch {}
    try { ordu.tick(now, top); } catch (e) { log('ORDU TICK ' + String(e?.message || e).slice(0, 80)); }
  }
  function coinFacts(sym, now) {
    const x = S.get(sym); if (!x || !(x.bid > 0)) return null; const mid = (x.bid + x.ask) / 2, pct = ms => { const p = midAgo(x, ms, now); return p ? r4((mid / p - 1) * 100) : null; };
    const f10 = flow(x, now - 10e3, now), f60 = flow(x, now - 60e3, now), z = gx.get(sym), gs = r => r ? { ok: r.ok === true, checked: r.checked === true, against: r.against ?? null, big: r.big ?? null, why: r.why ? String(r.why).slice(0, 120) : null } : null;
    return { s: sym, px: r4(mid), spreadBps: r4((x.ask / x.bid - 1) * 1e4), chgPct: { s10: pct(10e3), s60: pct(60e3), m5: pct(300e3) },
      flowUsd: { buy10s: Math.round(f10.b), sell10s: Math.round(f10.s), buy60s: Math.round(f60.b), sell60s: Math.round(f60.s) },
      bookTopUsd: { bid: Math.round(x.bq * x.bid), ask: Math.round(x.aq * x.ask) },
      liquidations10s: (() => { let L = 0, Sx = 0; for (const l of x.liq) if (now - l.t <= 10e3) { if (l.side === 'SELL') L += l.usd; else Sx += l.usd; } return { longsForcedUsd: Math.round(L), shortsForcedUsd: Math.round(Sx) }; })(),
      yourRecord: (() => { const r = side => { const q = bySym.JEV?.[sym]?.[side]; return q ? { n: q.n, netUsd: r4(q.net), winPct: q.n ? Math.round(100 * q.win / q.n) : null } : { n: 0 }; }; return { long: r('LONG'), short: r('SHORT') }; })(),
      goxel: z ? { ageSec: Math.round((now - z.at) / 1000), long: gs(z.L), short: gs(z.S) } : null,
      yourPlans: (() => { const d = duayenSym[sym] || {}, f = q => q ? { n: q.n, netUsd: r4(q.net) } : { n: 0 }; return { long: f(d.LONG), short: f(d.SHORT) }; })(),
      committee: (() => { const k = kurulGorus.get(sym); return k && now - k.at <= 600e3 ? { ageSec: Math.round((now - k.at) / 1000), long: k.long, short: k.short, votes: k.votes ?? null } : null; })() };
  }
  function duayenKarne() { return { yourPlans: { ...kanit('JEV_DUAYEN'), byKind: Object.fromEntries(Object.entries(duayenRec).map(([k, r]) => [k === 'IZLE' ? 'FOLLOW' : 'NOW', { n: r.n, netUsd: r4(r.net), winPct: r.n ? Math.round(100 * r.win / r.n) : null }])) },
    army: ordu.karne(3),
    // R2544.212 (kullanıcı 01.12: "bunca işlem beyne doğru iletiliyor mu?"): R2544.204'ten beri JEV'e gitmeyen beyin bulguları + yürütücünün gerçek/kâğıt sonuçları
    brain: { note: 'which entry conditions separated better and worse trades (median split, both halves >= 8; a hint, not proof)', findings: nedenler(2) },
    executed: (() => { const ex = executor ? executor.status() : null; if (!ex) return null; const r = (ex.recent || []).slice(0, 10).map(t => ({ mode: t.mode, sym: t.sym, side: t.side, variant: t.variant, why: t.why, sec: t.sec, netUsd: t.netUsd, leverage: t.leverage }));
      return { note: 'real (LIVE) / paper (TEST) ANLIK trades of the executor, after fees; each is also stored as a lesson in the brain', stats: ex.stats || null, last10: r }; })() }; }
  function karneDigest() { const out = {}; for (const v of VARIANTS) { const k = stats.KURAL[v.k], j = stats.JEV[v.k], last = k.list.slice(-KARNE.last);
      out[v.k] = { side: v.side, ...(v.mirrorOf ? { mirrorOf: v.mirrorOf } : {}), ruleOnly: { n: k.n, netUsd: r4(k.net), last30NetUsd: r4(last.reduce((a, b) => a + b, 0)) }, withYourPermit: { n: j.n, netUsd: r4(j.net), winPct: j.n ? Math.round(100 * j.win / j.n) : null } }; }
    return { note: 'net USD after fees per 400 USD trade, measured in THIS lane since start (forward, no backfill)', variants: out,
      brain: { note: 'which entry conditions separated better and worse rule-only trades (median split, both halves >= 8 trades; a hint, not proof)', findings: nedenler(2) }, army: ordu.karne(6) }; }
  async function jevRound() {
    if (jevBusy || (typeof jevPreauth !== 'function' && typeof jevDuayen !== 'function') || !top.length) return; jevBusy = true; const t0 = clock();
    try {
      const coins = top.map(s => coinFacts(s, t0)).filter(Boolean); if (!coins.length) return;
      jevStats.calls++; let r; const duayen = typeof jevDuayen === 'function', karne = duayen ? duayenKarne() : karneDigest(), menu = duayen ? ordu.menu(8, t0) : null; if (menu) lastMenu = menu;
      // R2544.216 açık ANLIK lotları JEV'e güncel kâr/en iyi kâr + canlı verilerle gider; JEV HOLD / TIGHTEN / EXIT_NOW der
      const openPositions = duayen && typeof executor?.openForJev === 'function' ? executor.openForJev(t0).map(p => ({ ...p, facts: coinFacts(p.sym, t0) })) : [];
      try { r = await Promise.race([duayen ? jevDuayen({ coins, menu, planSec: cfg.permitSec, karne, openPositions }) : jevPreauth({ coins, permitSec: cfg.permitSec, karne }), new Promise(res => { const tm = setTimeout(() => res({ ok: false, called: true, reason: 'ANLIK_JEV_TIMEOUT' }), 30000); tm.unref?.(); })]); }
      catch (e) { r = { ok: false, called: false, reason: String(e?.message || e).slice(0, 120) }; }
      const now = clock(); jevStats.lastAt = new Date(now).toISOString(); jevStats.lastDurationMs = now - t0;
      // R2544.199: JEV cevap veremezse kurul (yedek) oylar; o da veremezse izin yok. İznin kimden geldiği kayıtlı.
      if (!(r?.ok && r.perms) && typeof committeePreauth === 'function') { let k;
        try { k = await Promise.race([committeePreauth({ coins, permitSec: cfg.permitSec, karne }), new Promise(res => setTimeout(() => res({ ok: false, reason: 'ANLIK_KURUL_TIMEOUT' }), 70000))]); }
        catch (e) { k = { ok: false, reason: String(e?.message || e).slice(0, 120) }; }
        if (k?.ok && k.perms) { jevStats.byKurul++; r = { ...k, by: 'KURUL', jevReason: r?.reason || null }; } else { jevStats.kurulFail++; jevStats.kurulLastError = String(k?.reason || 'KURUL_FAILED').slice(0, 120); } }
      const nowP = clock();
      if (r?.ok && r.perms) { if (r.by !== 'KURUL') jevStats.ok++; jevStats.costUsd += Number(r.costUsd) || 0; const allowed = [];
        for (const [s, p] of Object.entries(r.perms)) { perm.set(s, { long: p.long === true, short: p.short === true, choice: p.choice || null, at: nowP, by: r.by || 'JEV' }); if (p.long || p.short) allowed.push(s.replace(/USDT$/, '') + ':' + (p.long && p.short ? 'IKISI' : p.long ? 'L' : 'S')); }
        recentDecisions.push({ t: nowP, by: r.by || 'JEV', ms: nowP - t0, allowed, none: coins.length - allowed.length }); while (recentDecisions.length > 30) recentDecisions.shift();
        // R2544.204 duayen planı: şimdi gir -> hemen; çalışanı izle -> tetik gelince (ofis + yürütücü milisaniyede). Kurul yedeği plan vermez (yalnız izin).
        if (r.plans && r.by !== 'KURUL') { lastPlans = []; for (const [s, p] of Object.entries(r.plans)) { if (p.choice === 'NONE') { plan.delete(s); lastPlans.push({ s, choice: 'NONE' }); continue; }
            plan.set(s, { ...p, at: nowP, used: 0 }); lastPlans.push({ s, ...p }); if (p.kind === 'SIMDI') ordu.openNow(p.id, s, nowP); }
          journal('ANLIK_DUAYEN_PLAN', null, { plans: lastPlans.filter(p => p.choice !== 'NONE').map(p => p.s.replace(/USDT$/, '') + ':' + p.choice), none: lastPlans.filter(p => p.choice === 'NONE').length, ask: r.ask || null });
          // R2544.216 JEV açık pozisyon emirleri (HOLD / TIGHTEN / EXIT_NOW) beklemeden anında uygulanır (sabit kural 10)
          if (Array.isArray(r.posActions) && r.posActions.length && typeof executor?.applyJevAction === 'function') {
            for (const act of r.posActions) { try { await executor.applyJevAction(act.id, act.action, { now: nowP }); } catch (e) { log('ANLIK JEV POS ' + String(e?.message || e).slice(0, 80)); } }
          }
          if (r.ask && typeof committeePreauth === 'function') { const c = coins.find(x => x.s === r.ask); if (c) Promise.race([committeePreauth({ coins: [c], permitSec: cfg.permitSec, karne: null }), new Promise(res => setTimeout(() => res({ ok: false }), 90000))])
            .then(k => { const v = k?.perms?.[r.ask]; if (k?.ok && v) kurulGorus.set(r.ask, { long: v.long === true, short: v.short === true, votes: v.votes ?? null, at: clock() }); }).catch(() => {}); } }
        jevStats.lastAllowed = allowed; jevStats.lastError = r.by === 'KURUL' ? 'JEV: ' + (r.jevReason || '?') + ' -> KURUL' : null; journal('ANLIK_JEV_IZIN', null, { by: r.by || 'JEV', coins: coins.length, allowed, durationMs: nowP - t0 }); }
      else { jevStats.fail++; jevStats.lastError = String(r?.reason || 'JEV_FAILED').slice(0, 120); recentDecisions.push({ t: nowP, by: 'YOK', ms: nowP - t0, allowed: [], none: coins.length, reason: jevStats.lastError }); while (recentDecisions.length > 30) recentDecisions.shift(); journal('ANLIK_JEV_IZIN_YOK', null, { reason: jevStats.lastError, durationMs: now - t0 }); }
    } finally { jevBusy = false; }
  }
  async function goxelRound() {
    if (gxBusy || typeof goxelCheck !== 'function' || !top.length) return; gxBusy = true;
    try { for (const s of [...top]) { try { const r = await goxelCheck(s); if (r && (r.L || r.S)) { gx.set(s, { at: clock(), L: r.L || null, S: r.S || null }); gxStats.looks++; gxStats.lastAt = new Date(clock()).toISOString(); } else gxStats.fail++; } catch { gxStats.fail++; } } }
    finally { gxBusy = false; }
  }
  async function pickTop() {
    const r = await (await fetchImpl('https://fapi.binance.com/fapi/v1/ticker/24hr')).json();
    return (Array.isArray(r) ? r : []).filter(x => /USDT$/.test(x.symbol) && Number(x.quoteVolume) >= cfg.minQuoteVolume).sort((a, b) => Number(b.priceChangePercent) - Number(a.priceChangePercent)).slice(0, cfg.topN).map(x => x.symbol);
  }
  // Fiyat: /stream (bookTicker). İşlem: /market/ws SUBSCRIBE (aggTrade; 30.11 /stream'de artık gelmiyor). Kopunca 300 ms'de, 5/15 sn sessizlikte yeniden bağlan.
  function connect(symbols) {
    want = symbols; for (const o of [bws, tws]) if (o) { try { o.onclose = null; o.close(); } catch {} }
    if (typeof WebSocketImpl !== 'function' || !symbols.length) return;
    const b = new WebSocketImpl('wss://fstream.binance.com/stream?streams=' + symbols.map(s => s.toLowerCase() + '@bookTicker').join('/')); bws = b;
    b.onmessage = ev => { try { const d = JSON.parse(ev.data).data; if (d) onBook(d, clock()); } catch {} };
    b.onerror = () => {}; b.onclose = () => { if (bws === b && running) { net.reconnects++; setTimeout(() => running && connect(want), 300); } };
    const t = new WebSocketImpl('wss://fstream.binance.com/market/ws'); tws = t;
    t.onopen = () => { try { t.send(JSON.stringify({ method: 'SUBSCRIBE', params: [...symbols.map(s => s.toLowerCase() + '@aggTrade'), '!forceOrder@arr'], id: 1 }));
      // R2544.215 işaret fiyatı (Binance stop/hedefi bununla tetikler): AYRI abonelik — reddedilirse işlem akışı etkilenmez
      try { t.send(JSON.stringify({ method: 'SUBSCRIBE', params: symbols.map(s => s.toLowerCase() + '@markPrice@1s'), id: 2 })); } catch {} } catch {} };
    t.onmessage = ev => { try { const d = JSON.parse(ev.data); if (d && d.e === 'aggTrade') onAgg(d, clock()); else if (d && d.e === 'forceOrder') onForce(d, clock()); else if (d && d.e === 'markPriceUpdate') onMark(d, clock()); } catch {} };
    t.onerror = () => {}; t.onclose = () => { if (tws === t && running) { net.reconnects++; setTimeout(() => running && connect(want), 300); } };
  }
  async function refreshTop() { try { const t = await pickTop(); const exOpen = (executor?.status?.()?.open || []).map(l => l.sym); const keep = [...new Set([...open.values()].map(o => o.sym).concat(exOpen))]; const u = [...new Set([...t, ...keep])];
    top = t; if (u.join() !== want.join()) connect(u); if (executor) executor.warm(t).catch(() => {}); } catch (e) { log('ANLIK TOP FAIL ' + String(e?.message || e).slice(0, 80)); } }
  async function start() {
    cfg = readConfig(root); if (!cfg.enabled || running) return status(); running = true; startedAt = clock(); net.lastBook = net.lastTrade = clock();
    await refreshTop(); if (!running) return status(); log('ANLIK GOLGE başladı ' + top.join(','));
    if (autoTimers) timers = [setInterval(() => { try { tick(); } catch {} }, 250), setInterval(refreshTop, 5 * 60e3),
      setInterval(() => { jevRound().catch(() => {}); }, cfg.jevEverySec * 1000), setInterval(() => { goxelRound().catch(() => {}); }, cfg.goxelEverySec * 1000),
      setInterval(() => { const now = clock(); if (want.length && (now - net.lastBook > 5000 || now - net.lastTrade > 15000)) { net.reconnects++; net.lastBook = net.lastTrade = now; connect(want); } }, 1000),
      setInterval(() => { try { otoCanli(); polSave(); gerSample(); walSample(); golgeKaydet(); lab.save(); } catch (e) { log('ANLIK OTO ' + String(e?.message || e).slice(0, 80)); } }, 60e3),
      setInterval(() => { const now = clock(); if (now - lastDersAt >= 600e3) { lastDersAt = now; const nd = nedenler(1), ks = Object.keys(nd); if (ks.length) journal('ANLIK_DERS', null, { bulgular: ks.slice(0, 6).map(k => ({ tur: k, ...nd[k].isaretler[0] })) }); } }, 60e3),
      setInterval(() => { sample(); if (dir) try { fs.writeFileSync(path.join(dir, 'ozet.json'), JSON.stringify(status(), null, 1)); } catch {} }, 60e3)];
    if (autoTimers) { setTimeout(() => goxelRound().catch(() => {}), 2000); setTimeout(() => jevRound().catch(() => {}), Math.min(cfg.warmSec * 1000, 120e3)); }
    return status();
  }
  function stop() { running = false; for (const t of timers) clearInterval(t); timers = []; for (const o of [bws, tws]) if (o) { try { o.onclose = null; o.close(); } catch {} } bws = tws = null; return status(); }
  function results() {
    const out = {}; for (const g of GATES) { const rows = {}; let n = 0, netSum = 0, fee = 0, win = 0;
      for (const v of VARIANTS) { const s = stats[g][v.k], b = [...s.list].sort((a, c) => a - c); n += s.n; netSum += s.net; fee += s.fee; win += s.win;
        rows[v.k] = { n: s.n, iptalEmir: s.cancelled, kazancPct: s.n ? Math.round(100 * s.win / s.n) : null, brutUsd: r4(s.gross), ucretUsd: r4(s.fee), netUsd: r4(s.net),
          enIyiHaricUsd: s.n ? r4(s.net - s.best) : 0, ortancaUsd: b.length ? r4(b[Math.floor(b.length / 2)]) : null }; }
      out[g] = { toplam: { n, kazancPct: n ? Math.round(100 * win / n) : null, ucretUsd: r4(fee), netUsd: r4(netSum) }, cesitler: rows }; }
    return out;
  }
  function status() {
    const now = clock();
    const ex = executor ? executor.status() : null;
    return { ok: true, version: ANLIK_VERSION, shadow: true, orders: !!(ex && ex.activeNow), enabled: cfg.enabled, running, startedAt: startedAt ? new Date(startedAt).toISOString() : null,
      minutes: startedAt ? Number(((now - startedAt) / 60000).toFixed(1)) : 0, coins: top, config: cfg, fees: { makerPct: MAKER * 100, takerPct: TAKER * 100 }, notionalUsd: NOTIONAL,
      streams: { reconnects: net.reconnects, maxBookGapSec: r4(net.gapMsMax / 1000), bookMsgs: net.book, tradeMsgs: net.trades, liquidations: net.liq || 0, marks: net.marks || 0 },
      jev: { ...jevStats, permits: [...perm.entries()].filter(([, p]) => now - p.at <= cfg.permitSec * 1000).map(([s, p]) => ({ s, long: p.long, short: p.short, by: p.by || 'JEV', ageSec: Math.round((now - p.at) / 1000) })) },
      goxel: { ...gxStats, fresh: [...gx.entries()].filter(([, z]) => now - z.at <= cfg.goxelEverySec * 2000).length },
      open: open.size, pending: pend.size, results: results(),
      live: ex ? { available: true, reason: null, note: 'Yürütücü hazır. TEST ve CANLI anahtarı ayrı; ikisini de kullanıcı açar.' }
        : { available: false, reason: 'GERCEK_EMIR_YURUTUCUSU_YOK', note: 'Bu hat yalnız gölgede ölçer; gerçek emir yürütücüsü bağlı değil.' },
      executor: ex, execOpened, ordu: ordu.status(15),
      duayen: { aktif: typeof jevDuayen === 'function', planSec: cfg.permitSec, everySec: cfg.jevEverySec, plans: [...plan.entries()].filter(([, p]) => now - p.at <= cfg.permitSec * 1000).map(([s, p]) => ({ s, choice: p.choice, kind: p.kind, side: p.side, id: p.id, leverage: p.leverage ?? null, ageSec: Math.round((now - p.at) / 1000), used: p.used || 0 })),
        lastPlans, menu: lastMenu, karne: duayenKarne().yourPlans, jevKendisi: ordu.jevKendisi(), kurul: [...kurulGorus.entries()].map(([s, k]) => ({ s, long: k.long, short: k.short, ageSec: Math.round((now - k.at) / 1000) })),
        maliyet: (() => { const per = jevStats.ok ? jevStats.costUsd / jevStats.ok : null; return { cagri: jevStats.calls, cevap: jevStats.ok, toplamUsd: r4(jevStats.costUsd), cagriBasiUsd: per === null ? null : Number(per.toFixed(6)),
          gunlukTahminUsd: per === null ? null : r4(per * 86400 / cfg.jevEverySec), aylikTahminUsd: per === null ? null : r4(per * 86400 * 30 / cfg.jevEverySec) }; })() },
      golgeHafiza: { ders: golgeDers.length, sonDers: golgeDers.slice(-5).reverse().map(l => ({ gate: l.gate, symbol: l.symbol, side: l.side, verdict: l.verdict, netPnl: l.netPnl, exitType: l.exitType })) },
      sanal: walStatus(now),
      gercek: gerStatus(now), // R2544.214
      cikisLab: labStatus(now), // R2544.215
      lig: { ...ordu.ligStatus(now), karsilastirma: { LIG: kanit('LIG'), LISTE: kanit('LISTE') },
        not: "Gölge yarışı: JEV'in listesi değişmez. Eski liste = JEV listesindeki kanıtlanmış 8 (ömür boyu karne); lig = koltuk sonrası sonuç. Aynı işlem ölçeği (400 $), ücret sonrası." },
      oto: { kurallar: OTO, onay: cfg.exec.autoLive, onayAt: cfg.exec.autoLiveAt, canliAcan: cfg.exec.liveBy, kanit: kanit(cfg.exec.gate),
        kapilar: Object.fromEntries(Object.keys(policy).map(g => [g, (({ n, netUsd, gecti }) => ({ n, netUsd, gecti }))(kanit(g))])) },
      brain: { ornek: Object.fromEntries(Object.entries(brain).map(([k, a]) => [k, a.length])), nedenler: nedenler(3) },
      ters: Object.fromEntries(VARIANTS.filter(v => !v.mirrorOf && VARIANTS.some(m => m.mirrorOf === v.k)).map(v => { const a = stats.KURAL[v.k], b = stats.KURAL[v.k + '_TERS'];
        return [v.k, { asil: { n: a.n, brutUsd: r4(a.gross), netUsd: r4(a.net) }, ters: { n: b.n, brutUsd: r4(b.gross), netUsd: r4(b.net) } }]; })),
      series: series.slice(-360), recentTrades: recentTrades.slice(-30).reverse(), recentDecisions: recentDecisions.slice(-15).reverse() };
  }
  return { start, stop, status, readConfig: () => readConfig(root), setConfig: patch => { const c = writeConfig(root, patch); cfg = c; if (!c.enabled && running) stop(); return c; },
    _test: { lab, onMark, labStatus, gercek: () => gercek, gerTick, gerSample, gerStatus, golgeDers: () => golgeDers, golgeKaydet, wallets, walSample, walStatus, walOpen, walClose, plan, duayenRec, kurulGorus, duayenKarne, ordu, signal, kanit, otoCanli, policy, polSave, polPush, onBook, onAgg, onForce, karneDigest, sample, nedenler, facts, brain, tick, jevRound, goxelRound, setTop: t => { top = t; }, perm, gx, coinFacts } };
}
module.exports = { createAnlikLane, readConfig, writeConfig, VARIANTS, GATES, EXEC_GATES, KARNE, ANLIK_VERSION, MAKER, TAKER };
