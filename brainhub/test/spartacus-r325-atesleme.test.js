'use strict';
// R2544.325 ATEŞLEME AJANLARI (KIVILCIM • ATEŞ • İKİNCİ DALGA). 16.12 CLO: 14:40 0,0339 → 15:05 0,0574 (+%69); coinin 24 sa hacmi 15 M'yi
// ancak 15:05'te geçtiği için SPARTACUS (Top-3 / evren, 15 M sınırı) CLO'yu hareketin %69'u bittikten sonra görebildi.
// Kullanıcı 16.12: "ateşlenecek ya da ateşlenen coini tespit edecek, benzer hareketleri takip edecek ajanlar ... JEV'e gerekçeleriyle ...
// üst panelde yanıp sönen TESPİT EDİLDİ kartı ... başka işlem açıkken yakalanırsa boşta bakiye ile, onay verilirse direkt işlem açılsın".
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const A = require('../atesleme-ajanlari');
const { createSpartacus, writeConfig, SPARTACUS_VERSION, buildAteslemePlan, isEligibleSpartacusUniverseRow } = require('../spartacus');
const root = path.join(__dirname, '..');

test('R2544.325 sürüm ve sabit eşikler (önceden yazıldı, kanıt değil)', () => {
  assert.match(SPARTACUS_VERSION, /^R2544\.362-SPARTACUS$/); // R2544.326+ ATEŞLEME'yi korur
  assert.match(A.ATESLEME.surum, /^R2544\.32[5-9]$/);
  assert.deepEqual(A.ATESLEME.ates, { pencereMs: 600000, fiyat: 0.08, minHacim: 1.5e6 });
  assert.deepEqual(A.ATESLEME.kivilcim, { pencereMs: 300000, hacimKat: 6, fiyat: 0.02, minHacim: 0.3e6 });
  assert.equal(A.ATESLEME.maxLot, 1);
  assert.equal(A.ATESLEME.stopMax, 0.033);
});

test('R2544.325 CLO 16.12 gerçek 1 dk verisi: KIVILCIM 14:47, ATEŞ 14:50 (0,04195) — eski 15 M yolu 15:05\'te ~%37 yukarıda görürdü', () => {
  const fx = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'clo-2026-12-16-1m.json'), 'utf8'));
  const d = A.createAteslemeDedektoru();
  const hepsi = [];
  for (const [ot, , , , c, qv24] of fx.mumlar) { const r = d.besle('CLOUSDT', ot + 60000, c, qv24, null); if (r) hepsi.push(...r); }
  const tsi = ms => new Date(ms + 3 * 3600e3).toISOString().slice(11, 16);
  const ilkKiv = hepsi.find(t => t.ajan === 'KIVILCIM'), ilkAtes = hepsi.find(t => t.ajan === 'ATES');
  assert.ok(ilkKiv && ilkAtes, JSON.stringify(hepsi.map(t => [tsi(t.at), t.ajan])));
  assert.equal(tsi(ilkKiv.at), '14:47'); assert.equal(ilkKiv.side, 'LONG');
  assert.equal(tsi(ilkAtes.at), '14:50'); assert.equal(ilkAtes.side, 'LONG'); assert.equal(ilkAtes.px, 0.04195);
  assert.ok(ilkAtes.qv24 < 15e6, 'tespit anında 24 sa hacim 15 M altında: ' + ilkAtes.qv24);
  assert.match(ilkAtes.gerekceTr, /^ATEŞ: CLO 10 dk \+%2\d,\d, 10 dk hacim 1,\d\d M \$.*KIVILCIM 3 dk önce gördü.*eski 15 M sınırı henüz görmüyor/);
  assert.ok(ilkKiv.at < ilkAtes.at, 'kıvılcım ateşten önce');
  const k = d.karneSatirlari().find(x => x.id === ilkAtes.id);
  assert.ok(k.gorunurAt > ilkAtes.at, 'coin sonra 15 M sınırını geçti');
  const dk = (k.gorunurAt - ilkAtes.at) / 60000, erken = k.gorunurPx / ilkAtes.px - 1;
  assert.ok(dk >= 10 && dk <= 20, 'eski yolun görmesi ' + dk + ' dk sonra');
  assert.ok(erken > 0.25, 'eski yol gördüğünde fiyat tespitten %' + (erken * 100).toFixed(1) + ' yukarıda');
  assert.ok(k.lehteEnCok > 0.4, '3 sa içinde lehte en uç %' + (k.lehteEnCok * 100).toFixed(1));
  const st = d.durum(fx.mumlar.at(-1)[0] + 60000);
  assert.equal(st.karne.ATES.erkenGorulen, 1);
  assert.ok(Array.isArray(st.son) && st.son.length >= 3);
});

// Yapay akış: her 10 sn bir örnek (canlı !ticker@arr ~1 sn; dedektör 10 sn'de bir örnekler)
function akis(d, sym, t0, adimlar) { // adimlar: [{ dk, px, qv }] arası doğrusal
  const out = []; let t = t0;
  for (let i = 1; i < adimlar.length; i++) {
    const a = adimlar[i - 1], b = adimlar[i], n = Math.round((b.dk - a.dk) * 6);
    for (let j = 1; j <= n; j++) { const f = j / n; t = t0 + (a.dk + (b.dk - a.dk) * f) * 60000;
      const r = d.besle(sym, t, a.px + (b.px - a.px) * f, a.qv + (b.qv - a.qv) * f, null); if (r) out.push(...r); }
  }
  return out;
}

test('R2544.325 dedektör: düz coin sessiz; geçmiş 9 dk dolmadan ATEŞ yok; düşüşte SHORT ATEŞ; aynı coin 20 dk tekrarlanmaz; KIVILCIM JEV adayı değil', () => {
  const T = Date.parse('2026-12-16T09:00:00Z');
  let d = A.createAteslemeDedektoru();
  assert.equal(akis(d, 'DUZUSDT', T, [{ dk: 0, px: 1, qv: 50e6 }, { dk: 30, px: 1.004, qv: 50.3e6 }]).length, 0, 'sakin coin');
  d = A.createAteslemeDedektoru();
  const erken = akis(d, 'HIZUSDT', T, [{ dk: 0, px: 1, qv: 5e6 }, { dk: 8, px: 1.2, qv: 9e6 }]);
  assert.ok(!erken.some(t => t.ajan === 'ATES'), '10 dk pencere dolmadan ATEŞ yok (yalnız KIVILCIM olabilir)');
  d = A.createAteslemeDedektoru();
  const dus = akis(d, 'DUSUSDT', T, [{ dk: 0, px: 2, qv: 40e6 }, { dk: 12, px: 2, qv: 40.2e6 }, { dk: 22, px: 1.8, qv: 43e6 }, { dk: 40, px: 1.6, qv: 46e6 }]);
  const atesler = dus.filter(t => t.ajan === 'ATES');
  assert.equal(atesler.length, 1, 'ikinci düşüş dalgası 20 dk içinde yeniden ATEŞ sayılmaz: ' + JSON.stringify(dus.map(t => [t.ajan, (t.at - T) / 60000])));
  assert.equal(atesler[0].side, 'SHORT');
  assert.ok(atesler[0].chg10 <= -0.08 && atesler[0].v10 >= 1.5e6);
  const now = atesler[0].at;
  assert.ok(d.adaylar(now).some(t => t.id === atesler[0].id));
  assert.ok(!d.adaylar(now).some(t => t.ajan === 'KIVILCIM'), 'KIVILCIM yalnız takip');
  assert.equal(d.adaylar(now + A.ATESLEME.tetikOmurMs + 1).length, 0, 'tetik ömrü 2 dk');
  assert.equal(A.createAteslemeDedektoru().besle('kotu', T, 1, 1), null);
  assert.equal(A.createAteslemeDedektoru().besle('XUSDT', T, 0, 1), null);
});

test('R2544.325 İKİNCİ DALGA: ateşlenen coin ilk hareketin %20–65\'ini geri verip aynı yönde yeniden hızlanınca', () => {
  const T = Date.parse('2026-12-16T09:00:00Z'), d = A.createAteslemeDedektoru();
  const r = akis(d, 'DLGUSDT', T, [{ dk: 0, px: 1, qv: 8e6 }, { dk: 11, px: 1, qv: 8.05e6 }, { dk: 21, px: 1.2, qv: 11e6 }, { dk: 35, px: 1.12, qv: 12e6 },
    { dk: 45, px: 1.12, qv: 12.2e6 }, { dk: 50, px: 1.165, qv: 13.2e6 }]);
  const dalga = r.find(t => t.ajan === 'IKINCI_DALGA');
  assert.ok(dalga, JSON.stringify(r.map(t => [t.ajan, Math.round((t.at - T) / 60000)])));
  assert.equal(dalga.side, 'LONG');
  assert.ok(dalga.geriCekilme >= 0.2 && dalga.geriCekilme <= 0.65, 'geri çekilme ' + dalga.geriCekilme);
  assert.match(dalga.gerekceTr, /^İKİNCİ DALGA: DLG \d+ dk önce ateşlendi \(LONG\), ilk hareketin %\d+'ini geri verdi/);
  // derin geri çekilme (%90) dalga sayılmaz
  const d2 = A.createAteslemeDedektoru();
  const r2 = akis(d2, 'DRNUSDT', T, [{ dk: 0, px: 1, qv: 8e6 }, { dk: 11, px: 1, qv: 8.05e6 }, { dk: 21, px: 1.2, qv: 11e6 }, { dk: 35, px: 1.02, qv: 12e6 },
    { dk: 45, px: 1.02, qv: 12.2e6 }, { dk: 50, px: 1.06, qv: 13.2e6 }]);
  assert.ok(!r2.some(t => t.ajan === 'IKINCI_DALGA'), 'hareketin %90\'ı geri verildi: dalga değil');
});

test('R2544.325 tetik tazeliği ve plan: 2 dk ömür, ters yönde %1,155 kaçış bayat; stop 1 dk yapı + ATR, %1,2–%3,3, hedef 4R', () => {
  const T = Date.parse('2026-12-16T11:50:00Z');
  const sig = { sym: 'CLOUSDT', side: 'LONG', agent: 'ATESLEME', trigger: 'ATESLEME_ATES', score: 80, triggered: true, at: T, atesleme: { at: T, px: 0.04195 } };
  assert.equal(A.tetikTaze(sig, T + 60000, 0.0425).at, T + 60000, 'lehe gitti: taze');
  assert.equal(A.tetikTaze(sig, T + 60000, 0.04195 * (1 - 0.011)).triggered, true, '%1,1 ters: hâlâ taze');
  assert.equal(A.tetikTaze(sig, T + 60000, 0.04195 * (1 - 0.012)), null, '%1,2 ters: bayat (stop tavanının %35\'i)');
  assert.equal(A.tetikTaze(sig, T + 120001, 0.042), null, '2 dk sonra bayat');
  assert.equal(A.tetikTaze({ ...sig, side: 'SHORT' }, T + 1000, 0.04195 * 1.012), null, 'SHORT\'ta yukarı kaçış bayat');
  assert.equal(A.tetikTaze(null, T, 1), null);
  const k1 = Array.from({ length: 20 }, (_, i) => ({ openTime: i, closeTime: i + 1, open: 100, close: 100.1, high: 100.3, low: 99.9 }));
  let p = A.planHesapla({ side: 'LONG', px: 100.2, k1 });
  assert.equal(p.ok, true); assert.equal(p.stopPct, 0.012, 'dar yapı → taban %1,2'); assert.equal(p.tavan, false);
  assert.ok(Math.abs(p.targetPct - 0.048) < 1e-9, 'hedef 4R');
  const k2 = k1.map((c, i) => i >= 15 ? { ...c, low: 90 } : c);
  p = A.planHesapla({ side: 'LONG', px: 100.2, k1: k2 });
  assert.equal(p.stopPct, 0.033); assert.equal(p.tavan, true); assert.equal(p.stopBasis, 'ATESLEME_STOP_TAVANI');
  p = A.planHesapla({ side: 'SHORT', px: 99.8, k1 });
  assert.ok(p.stopPx > 99.8 && p.targetPx < 99.8, 'SHORT stop yukarıda, hedef aşağıda');
  assert.equal(A.planHesapla({ side: 'X', px: 1 }).ok, false);
});

test('R2544.325 SPARTACUS planı: ATEŞLEME yalnız tespitin yönünde, gerekçe JEV planında; yön anahtarı kapalıysa plan yok; evren uygunluğu sıralamadan bağımsız', () => {
  const now = Date.parse('2026-12-16T11:50:05Z');
  const k1 = Array.from({ length: 30 }, (_, i) => { const ot = now - (31 - i) * 60000; return { openTime: ot, closeTime: ot + 59999, open: 0.041, close: 0.0415, high: 0.0418, low: 0.0409, volume: 1, quoteVolume: 1 }; });
  const t = { id: 'AT1', ajan: 'ATES', side: 'LONG', at: now - 5000, px: 0.04195, chg5: 0.1, chg10: 0.238, v5: 1e6, v10: 1.78e6, hacimKat: 100, qv24: 4.65e6, gerekceTr: 'ATEŞ: CLO 10 dk +%23,8' };
  const sig = { sym: 'CLOUSDT', at: now, triggered: true, score: 80, side: 'LONG', agent: 'ATESLEME', trigger: 'ATESLEME_ATES', atesleme: t };
  const blocked = {};
  const plans = buildAteslemePlan({ sym: 'CLOUSDT', frames: { '1m': k1 }, book: { bid: 0.0419, ask: 0.04195 }, cfg: { longEnabled: true, shortEnabled: true }, arenaSignal: sig, closedAt: now - 5000, now, blocked });
  assert.equal(plans.length, 1, JSON.stringify(blocked));
  const p = plans[0];
  assert.equal(p.side, 'LONG'); assert.equal(p.top3Agent, 'ATESLEME'); assert.equal(p.lane, 'TOP3_ARENA'); assert.equal(p.top3Arena, true);
  assert.ok(p.stopPct >= 0.012 && p.stopPct <= 0.033); assert.ok(p.safeLev >= 10);
  assert.equal(p.atesleme.ajan, 'ATES'); assert.equal(p.atesleme.tespitPx, 0.04195);
  assert.match(p.entryReasonTr, /^ATEŞLEME • ATEŞ • ATEŞ: CLO 10 dk/);
  const b2 = {};
  assert.equal(buildAteslemePlan({ sym: 'CLOUSDT', frames: { '1m': k1 }, book: { bid: 0.0419, ask: 0.04195 }, cfg: { longEnabled: false, shortEnabled: true }, arenaSignal: sig, now, blocked: b2 }).length, 0);
  assert.equal(b2.LONG, 'OFFICE_DIRECTION_DISABLED');
  assert.equal(isEligibleSpartacusUniverseRow({ sym: 'CLOUSDT', tier: 'ATESLEME', atesleme: true, rank: null, chg24: -12 }), true, 'düşüş ateşlemesi de JEV\'e gider');
  assert.equal(isEligibleSpartacusUniverseRow({ sym: 'CLOUSDT', tier: 'TOP6', atesleme: true, rank: 50, chg24: -12 }), false, 'bayrak tek başına kapıyı açmaz');
});

// --- Lot kapısı: kendi 1 lotu, normal lot sınırına sayılmaz; CANLI'da boşta bakiye şartı ---
const T0 = Date.parse('2026-12-16T11:50:00Z');
function harness({ live = false, bakiye = null, maxPositions = 1 } = {}) {
  const box = { now: T0, orders: [] };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r325-'));
  writeConfig(dir, { commanderScan: true, test: !live, live, committeeEnabled: false, jevEnabled: false, marginQuote: 33, leverage: 10, maxPositions });
  const sp = createSpartacus({
    root: dir, dataDir: path.join(dir, 'data'), clock: () => box.now, autoTimers: false, testMode: () => !live, armed: () => true,
    balance: () => { if (typeof bakiye === 'function') return bakiye(); return bakiye; },
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }), fetchUniverse: async () => [], fetchFrames: async () => null,
    fetchBook: async () => ({ bid: 1.0, ask: 1.0001, bq: 500000, aq: 500000, receivedAt: box.now, exchangeAt: box.now - 20 }),
    streamSnapshotOf: () => ({ available: true, bid: 1.0, ask: 1.0001, ageMs: 100, asOf: box.now - 100 }),
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: ['AAAUSDT', 'CLOUSDT', 'BBBUSDT', 'CCCUSDT'].map(symbol => ({ symbol, filters: [{ filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' }, { filterType: 'PRICE_FILTER', tickSize: '0.0001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] })) };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 25,maintMarginRatio:.005 }] }];
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') return { symbol: params.symbol, leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order') { box.orders.push(params); return { symbol: params.symbol, clientOrderId: params.newClientOrderId, orderId: box.orders.length, status: 'FILLED', executedQty: params.quantity, avgPrice: '1.0001' }; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 9 }; }, async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  return { sp, box };
}
const cand = (sym, extra = {}) => ({ sym, side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, px: 1.0001, stopPct: 0.02, stopPx: 0.981, targetPct: 0.08, targetPx: 1.081, entryReasonTr: 'test', ...extra });
const atesCand = (sym, id = 'AT-' + sym) => cand(sym, { top3Agent: 'ATESLEME', atesleme: { surum: 'R2544.325', id, ajan: 'ATES', tespitAt: T0, tespitPx: 1.0, chg10: 0.2, v10: 2e6, qv24: 5e6 } });
const book = { bid: 1.0, ask: 1.0001, bq: 500000, aq: 500000 };

test('R2544.325 lot: normal lot açıkken (lot sınırı 1) ATEŞLEME lotu açılır; ikinci ATEŞLEME lotu yok; normal lot sınırı aynen kalır; lot ve ders ateşleme kaydını taşır', async () => {
  const h = harness();
  await h.sp.openLot({ cand: cand('AAAUSDT'), book });
  assert.equal(h.sp._test.lots.size, 1);
  assert.equal(h.sp._test.ateslemeSlotGate().ok, true);
  const r = await h.sp.openLot({ cand: atesCand('CLOUSDT'), book });
  const lot = [...h.sp._test.lots.values()].find(l => l.sym === 'CLOUSDT');
  assert.ok(lot, 'ATEŞLEME lotu açıldı: ' + JSON.stringify(r));
  assert.equal(lot.marginQuote, 33, 'marj kullanıcının rakamı');
  assert.ok(lot.leverage >= 10);
  assert.equal(lot.atesleme.ajan, 'ATES'); assert.equal(lot.atesleme.id, 'AT-CLOUSDT');
  assert.equal(h.sp._test.ateslemeLotSayisi(), 1);
  assert.deepEqual(h.sp._test.ateslemeSlotGate(), { ok: false, reason: 'ATESLEME_LOT_DOLU' });
  const r2 = await h.sp.openLot({ cand: atesCand('BBBUSDT'), book });
  assert.ok(![...h.sp._test.lots.values()].some(l => l.sym === 'BBBUSDT'), 'ikinci ATEŞLEME lotu açılmadı: ' + JSON.stringify(r2));
  await h.sp.openLot({ cand: cand('CCCUSDT'), book });
  assert.ok(![...h.sp._test.lots.values()].some(l => l.sym === 'CCCUSDT'), 'normal lot sınırı (1) ATEŞLEME lotunu saymadan doldu');
});

test('R2544.325 CANLI bakiye kapısı: boşta bakiye marjın %105\'i (34,65 $) değilse, okunamıyorsa ya da 3 dk\'dan eskiyse ATEŞLEME girmez (TEST\'te bakiye freni yok)', () => {
  let b = { ok: true, kip: 'LIVE', available: 20, wallet: 75, yasSn: 4 };
  const h = harness({ live: true, bakiye: () => b });
  assert.equal(h.sp._test.ateslemeSlotGate().reason, 'ATESLEME_BAKIYE_YETERSIZ');
  b = { ...b, available: 34.6 }; assert.equal(h.sp._test.ateslemeSlotGate().ok, false);
  b = { ...b, available: 34.7 }; assert.equal(h.sp._test.ateslemeSlotGate().ok, true);
  b = { ...b, yasSn: 200 }; assert.equal(h.sp._test.ateslemeSlotGate().ok, false, 'bayat bakiye');
  b = null; assert.equal(h.sp._test.ateslemeSlotGate().ok, false, 'okunamadı');
  const h2 = harness({ live: true, bakiye: () => { throw new Error('ag'); } });
  assert.equal(h2.sp._test.ateslemeSlotGate().ok, false, 'hata → kapalı-güvenli');
  assert.equal(harness({ live: false, bakiye: null }).sp._test.ateslemeSlotGate().ok, true, 'TEST = CANLI kuralı: TEST\'te marj yüzünden frenlenmez');
});

// --- Uçtan uca: canlı akış tespiti → JEV (gerekçeyle) → başka lot açıkken onayla direkt giriş; Office kartı durumu ---
function uctanUca({ r329=false, jevCevap = 'LONG', live = true, bakiye = { ok: true, kip: 'LIVE', available: 60, wallet: 75, yasSn: 3 } } = {}) {
  const { createJevClient } = require('../jev-decision');
  const { marketPacket } = require('../jev-market-packet');
  const engine = require('../engine');
  const box = { now: Date.parse('2026-12-16T11:50:05Z'), jev: 0, paket: null, emirler: [] };
  const duz = (ms, n, reference) => Array.from({ length: n }, (_, i) => { const base=t.side==='SHORT'?.084-reference:reference; const ot = Math.floor(box.now / ms) * ms - (n - i) * ms;
    return { openTime: ot, closeTime: ot + ms - 1, open: base, high: base * 1.004, low: base * 0.996, close: base, volume: 2000, quoteVolume: 200000, takerBuyQuote: 100000 }; });
  const tfs = ['1m', '3m', '5m', '15m', '30m', '1h', '4h'];
  const frames = () => ({ '1m': duz(60000, 64, 0.0418), '3m': duz(180000, 64, 0.041), '5m': duz(300000, 64, r329?.0416:0.04), '15m': duz(900000, 64, r329?.0416:0.038), '30m': duz(1800000, 64, 0.036),
    '1h': duz(3600000, 64, 0.035), '4h': duz(14400000, 64, 0.034), requireShortFrames: true,
    observations: Object.fromEntries(tfs.map(tf => [tf, { requestAt: box.now - 60, observedAt: box.now - 40, forming: null }])) });
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r325-uc-'));
  writeConfig(dir, { geriCekilmeR: 0, commanderScan: true, test: !live, live, committeeEnabled: false, marginQuote: 33, leverage: 10, maxPositions: 1,
    entryMode: 'MARKET', makerGiris: false, kovalamaFreni: false, longEnabled: true, shortEnabled: true, roiAvci: false, top6Model: r329, top6ModelMarj:19 });
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'jev.json'), '{"enabled":true}');
  const client = createJevClient({ root: dir, clock: () => box.now, apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_u, init) => { box.jev++; box.paket = JSON.parse(init.body);
      const a = jevCevap === 'WAIT' ? { decision: { choice: 'WAIT', confidence: 0.6 }, reason: { choice: 'EVIDENCE' } }
        : { decision: { choice: jevCevap, confidence: 0.7 }, p_1r_long: { noul: jevCevap==='SHORT'?0.38:0.62 }, p_1r_short: { noul: jevCevap==='SHORT'?0.62:0.38 }, reason: { choice: 'FLOW' } };
      return new Response(JSON.stringify({ answers: a })); } });
  const mid = () => 0.0420;
  const q = () => ({ bid: mid() - 0.00001, ask: mid() + 0.00001, bq: 500000, aq: 500000, receivedAt: box.now, exchangeAt: box.now - 100 });
  const t = { id: 'AT9-' + (box.now - 3000), ajan: 'ATES', ajanTr: 'ATEŞ', sym: 'CLOUSDT', side: 'LONG', at: box.now - 3000, px: 0.04195, chg5: 0.1, chg10: 0.238, v5: 1e6, v10: 1.78e6, hacimKat: 100,
    qv24: 4.65e6, chg24: 30, gerekceTr: 'ATEŞ: CLO 10 dk +%23,8, 10 dk hacim 1,78 M $; KIVILCIM 3 dk önce gördü (24 sa hacim 4,65 M $: eski 15 M sınırı henüz görmüyor)' };
  const sp = createSpartacus({
    root: dir, dataDir: path.join(dir, 'data'), clock: () => box.now, autoTimers: false, testMode: () => !live, armed: () => true,
    ...(r329?{top6Model:{secimAl:()=>({sym:'CLOUSDT',saat:1,sira:2,sonAt:box.now+60000,side:'SHORT',puan:.013}),isle:(_s,r)=>box.result=r},
      mmObserver:{read:()=>require('../microstructure-state').measure({book:{bid:.04194,ask:.04196,at:box.now},bookHistory:[],trades:[]},box.now),
      record:k=>(box.events??=[]).push(k),status:()=>({}),stop(){}}}:{}),
    balance: () => bakiye,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    fetchUniverse: async () => [], liveTop3Of: () => ({ ok: true, top3: [], atesleme: { surum: 'R2544.325', izlenen: 512, aktif: [t], son: [t], karne: {} } }),
    fetchFrames: async () => frames(), fetchBook: async () => q(),
    streamSnapshotOf: sym => ({ available: true, symbol: sym, ageMs: 100, ...q(), asOf: box.now - 100, bookAsOf: box.now - 150, cvdAgeMs: 300,
      orderFlow: { windows: { '30s': { buyRatio: t.side==='SHORT'?0.3:0.7, trades: 60, coverageMs: 29000 }, '60s': { buyRatio: t.side==='SHORT'?0.3:0.7, trades: 90 } }, tradeClock: { fast: { buyRatio: t.side==='SHORT'?0.3:0.7, priceMoveBps: t.side==='SHORT'?-5:5 }, noiseBps20: 5, intensityRatio: 1.5 } } }),
    derivativesOf: async () => ({ available: true, asOf: box.now, oi: { delta5mPct: box.oi??0.4 }, funding: { ratePct: 0.01 } }),
    microstructureOf: async () => ({ available: true, l2DepthUsd: 80000, depth20Imbalance: 0.1 }),
    liquidationsOf: async () => ({ ws15m: { count: 0, longQuote: 0, shortQuote: 0 } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: Object.fromEntries(tfs.map(tf => [tf, engine.structure(frames()[tf], tf)])),
      timingFrames: { '1m': engine.structure(frames()['1m'], '1m') }, livePrice: mid(), microstructure: { available: true, ...q() } }),
    jevCommander: client.sovereignSpartacusCommander,
    transport: {
      async _fetchJson(m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: ['CLOUSDT', 'AAAUSDT'].map(symbol => ({ symbol, filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.00001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] })) };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 25,maintMarginRatio:.005 }] }];
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') return { symbol: params.symbol, leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order' && m === 'POST') { box.emirler.push(params); return { symbol: params.symbol, clientOrderId: params.newClientOrderId, orderId: box.emirler.length, status: 'FILLED', executedQty: params.quantity, avgPrice: params.symbol === 'CLOUSDT' ? String(mid() + (params.side==='SELL'?-0.00001:0.00001)) : '1.0001' }; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 801 }; }, async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  return { sp, box, t };
}

test('R2544.325 uçtan uca: AAA açıkken (lot sınırı 1) CLO ATEŞ tespiti JEV\'e gerekçeyle gider, JEV LONG der, boşta bakiyeyle lot direkt açılır; kart GİRİLDİ', async () => {
  const h = uctanUca();
  await h.sp.openLot({ cand: { sym: 'AAAUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, px: 1.0001, stopPct: 0.02, stopPx: 0.981, targetPct: 0.08, targetPx: 1.081, entryReasonTr: 'test' }, book: { bid: 1, ask: 1.0001, bq: 5e5, aq: 5e5 } });
  assert.equal(h.sp._test.lots.size, 1, 'başka işlem açık');
  const r = await h.sp.top3ArenaTick();
  const lot = [...h.sp._test.lots.values()].find(l => l.sym === 'CLOUSDT');
  const st = h.sp._test.ateslemeStatus();
  assert.equal(h.box.jev, 1, 'JEV bir kez soruldu: ' + JSON.stringify({ r, kart: st.kart, isl: [...h.sp._test.ateslemeIslenen.values()] }));
  // JEV paketi büyümesi: ATEŞLEME yalnız plan içinde gerekçe + tespit özeti ekler (komutan isteği tam bağlam kipinde; ölçülen büyüme)
  const govde = JSON.stringify(h.box.paket), bayt = Buffer.byteLength(govde);
  assert.ok(lot, 'ATEŞLEME lotu açıldı: ' + JSON.stringify({ r, kart: st.kart }));
  const ekBayt = govde.includes('ATESLEME') ? Buffer.byteLength(JSON.stringify(lot.atesleme)) + 2 * Buffer.byteLength(h.t.gerekceTr) + 64 : 0; // tespit özeti + gerekçe (atesleme.gerekceTr ve entryReasonTr) + alan adları
  console.log('JEV_ISTEK_BAYT', bayt, 'ATESLEME_EK_BAYT_YAKLASIK', ekBayt);
  assert.ok(ekBayt > 0 && ekBayt < 2048, 'ATEŞLEME eki 2 kB altında: ' + ekBayt);
  assert.ok(JSON.stringify(h.box.paket).includes('eski 15 M sınırı henüz görmüyor'), 'JEV gerekçeyi plan içinde görür');
  assert.ok(lot, 'ATEŞLEME lotu açıldı: ' + JSON.stringify({ r, kart: st.kart }));
  assert.equal(lot.top3Agent, 'ATESLEME'); assert.equal(lot.side, 'LONG'); assert.equal(lot.marginQuote, 33);
  assert.equal(lot.atesleme.ajan, 'ATES');
  assert.equal(r.dispatched, 'CLOUSDT');
  assert.equal(st.jevGiden,1);
  assert.equal(st.kart[0].jevDurum, 'GIRILDI');
  assert.equal(st.tespitVar, true); assert.equal(st.acikLot.length, 1);
  const snap = h.sp.status();
  assert.equal(snap.atesleme.kart[0].sym, 'CLOUSDT', 'Office durumunda kart');
  assert.ok((snap.agents || []).some(a => a.id === 'ATESLEME'), 'ajan listesinde ATEŞLEME');
  await h.sp.top3ArenaTick();
  assert.equal(h.box.jev, 1, 'aynı tespit JEV\'e ikinci kez gitmez');
});

test('R2544.325 uçtan uca: JEV BEKLE derse işlem yok, kart "TAKİP EDİLİYOR" (JEV_BEKLE), aynı tespit yeniden sorulmaz; CANLI bakiye yetersizse JEV\'e hiç gitmez', async () => {
  const h = uctanUca({ jevCevap: 'WAIT' });
  await h.sp.top3ArenaTick();
  assert.equal(h.box.jev, 1);
  assert.equal(h.sp._test.lots.size, 0);
  assert.equal(h.sp._test.ateslemeStatus().kart[0].jevDurum, 'JEV_BEKLE');
  h.box.now += 15000; await h.sp.top3ArenaTick();
  assert.equal(h.box.jev, 1, 'JEV kararı tespit başına bir kez');
  const h2 = uctanUca({ bakiye: { ok: true, kip: 'LIVE', available: 10, wallet: 75, yasSn: 3 } });
  await h2.sp.top3ArenaTick();
  assert.equal(h2.box.jev, 0, 'bakiye yetersiz: JEV kredisi harcanmaz');
  const k = h2.sp._test.ateslemeStatus().kart[0];
  assert.equal(k.jevDurum, 'ATLANDI'); assert.equal(k.neden, 'ATESLEME_BAKIYE_YETERSIZ');
});

test('R2544.325 kurulum ve Office: yeni dosya iki kurulum listesinde; anahtar ayar izinlerinde; yanıp sönen TESPİT EDİLDİ kartı üst panelde', () => {
  for (const f of ['manage.ps1', path.join('jev-brain', 'JEV-DEPLOY.ps1')]) assert.match(fs.readFileSync(path.join(root, f), 'utf8'), /'atesleme-ajanlari\.js'/, f);
  const srv = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
  assert.match(srv, /const allow=\[[^\]]*'ilk20Kural','atesleme'(?:,'erkenKismi')?\];\s*\n\s*const p=body/);
  assert.match(srv, /'top6Model','ilk20Kural','atesleme'(?:,'erkenKismi')?\]\)if\(k in p&&typeof p\[k\]!=='boolean'\)/);
  assert.match(fs.readFileSync(path.join(root, 'office-dashboard', 'office-server.js'), 'utf8'), /'ilk20Kural', 'atesleme'(?:, 'erkenKismi')?\]\) if \(typeof b\[k\] === 'boolean'\)/);
  const html = fs.readFileSync(path.join(root, 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(html, /el\.innerHTML=heroHtml\+spAteslemeKart\(sp\)\+walletStrip/);
  assert.match(html, /@keyframes spAtesBlink/);
  assert.match(html, /🔥 TESPİT EDİLDİ — ATEŞLEME AJANLARI/);
  assert.match(html, /prefers-reduced-motion:reduce\)\{\.sp-ates\.blink\{animation:none/);
  assert.match(html, /wire\('spBtnAtes',\(\)=>spSave\(\{atesleme:cfg\.atesleme===false\}\)\)/);
  // kart işlevi tarayıcı dışında da çalışır (esc ile)
  const m = html.match(/function spAteslemeKart\(sp\)\{[\s\S]*?\n\}\n/);
  assert.ok(m, 'kart işlevi bulundu');
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const kart = new Function('esc', m[0] + '; return spAteslemeKart;')(esc);
  const out = kart({ atesleme: { acik: true, izlenen: 500, jevGiden: 1, kart: [{ id: 'a', ajan: 'ATES', ajanTr: 'ATEŞ', sym: 'CLOUSDT', side: 'LONG', chg10: 0.238, chg5: 0.1, v10: 1.78e6, hacimKat: 100, qv24: 4.65e6, chg24: 30, yasSn: 30, jevDurum: 'JEV_BEKLE', gerekceTr: '<b>x</b>' }], golgeKarne: {}, gercek: {} } });
  assert.match(out, /class="sp-ates blink"/); assert.match(out, /JEV: TAKİP EDİLİYOR/); assert.match(out, /&lt;b&gt;x&lt;\/b&gt;/, 'gerekçe kaçışlı');
  assert.match(kart({ atesleme: { acik: true, kart: [], golgeKarne: {}, gercek: {} } }), /class="sp-ates idle"/);
  assert.equal(kart({}), '');
});

test('R2544.325 canlı akış: !ticker@arr satırları (s/c/q/P) 15 M sınırı olmadan dedektöre gider; anlık görüntüde atesleme durumu', () => {
  const { createLiveTop3Feed } = require('../spartacus');
  let now = Date.parse('2026-12-16T11:30:00Z');
  const f = createLiveTop3Feed({ WebSocketImpl: null, fetchImpl: null, clock: () => now });
  let px = 1, qv = 5e6; // 24 sa hacim 5 M: eski Top-3 yolu (15 M) görmez
  for (let i = 0; i <= 120; i++) { now += 10000; if (i > 60) { px *= 1.003; qv += 60000; } f.ingestArray([{ s: 'TSTUSDT', c: String(px), q: String(qv), P: '5' }], now); }
  const s = f.snapshot();
  assert.equal(s.top3.length, 0, 'eski yol görmüyor');
  assert.equal(s.atesleme.izlenen, 1);
  assert.ok(s.atesleme.aktif.some(t => t.ajan === 'ATES' && t.side === 'LONG' && t.sym === 'TSTUSDT'), JSON.stringify(s.atesleme.aktif));
});

test('R329 TOP6 suggestion reaches actual serialized JEV request, WAIT means zero orders',async()=>{
 const {sp,box}=uctanUca({r329:true,jevCevap:'WAIT'});
 const r=await sp._test.top6ModelTick();
 assert.equal(box.jev,1,JSON.stringify(r));
 const packet=JSON.stringify(box.paket);
 assert.ok(packet.includes('top6Pick')&&packet.includes('specialist')&&packet.includes('PAIRED_RECEIPTS'),packet.length+' bytes');
 assert.ok(/marginQuote.{1,8}19/.test(packet),'correct sizing in JEV request');
 assert.equal(box.emirler.length,0);
 assert.deepEqual(box.events.slice(0,2),['ENTRY','ANSWER']);
 console.log('R329_WAIT_BYTES',Buffer.byteLength(packet));
});

test('R329 TOP6 cannot force SHORT when JEV chooses LONG',async()=>{
 const {sp,box}=uctanUca({r329:true});
 const r=await sp._test.top6ModelTick();
 assert.equal(box.jev,1,JSON.stringify(r));
 assert.ok(r.ok,JSON.stringify(r));
 assert.equal(r.side,'LONG');assert.equal(box.emirler.length,1);assert.ok(Math.abs(Number(box.emirler[0].quantity)*.04201-190)<.1);assert.ok(box.events.includes('FILL'));
});

test('R348 SHORT signed plan reaches JEV and only SELL is executed with upper protective stop',async()=>{
 const h=uctanUca({jevCevap:'SHORT'});
 h.box.oi=0.1;
 Object.assign(h.t,{side:'SHORT',chg5:-.1,chg10:-.238,chg24:-30,px:.04205,gerekceTr:'CLO SHORT -23.8%'});
 await h.sp.top3ArenaTick();
 const l=[...h.sp._test.lots.values()][0];
 assert.equal(h.box.jev,1);assert.equal(l?.side,'SHORT',JSON.stringify(h.sp._test.ateslemeStatus().kart).slice(0,380));
 assert.ok(l.stopPx>l.entryPrice);
 assert.equal(h.sp._test.ateslemeStatus().jevGiden,1);
 assert.equal(h.box.emirler[0].side,'SELL');
 assert.match(JSON.stringify(h.box.paket),/review348/);
});
test('R348 opposite JEV choice cannot trade other side of an ignition',async()=>{
 const h=uctanUca({jevCevap:'SHORT'});await h.sp.top3ArenaTick();
 assert.equal(h.box.jev,1);assert.equal(h.box.emirler.length,0);
});

test('R348 SHORT JEV approval does not override institutional risk on flat candles and rising OI',async()=>{
 const h=uctanUca({jevCevap:'SHORT'});
 Object.assign(h.t,{side:'SHORT',chg5:-.1,chg10:-.238,chg24:-30,px:.04205,gerekceTr:'CLO SHORT -23.8%'});
 await h.sp.top3ArenaTick();
 assert.equal(h.box.jev,1);assert.equal(h.box.emirler.length,0);
 assert.equal(h.sp._test.ateslemeStatus().kart[0].neden,'BALINA_AKISINA_KARSI');
});
