'use strict';
// R2544.320 TOP6-MODEL ajanı. Sahte borsa: yalnız uydurma anahtarlar, gerçek ağ yok; Python yan servisi sahte süreçle taklit edilir.
// Kullanıcı 16.12: "ekle deploy et" (stop %7, hedef %14, en çok 48 sa, 10x, en çok 2 lot, JEV veto edemez) ve
// "50 dolar marj ile başlayacak … ben marjı kaç seçersem o" (marj = kullanıcının rakamı, küçültülmez).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { EventEmitter } = require('node:events');
const T6 = require('../top6-model');
const { createSpartacus, writeConfig, readConfig } = require('../spartacus');
const HOUR = 3600e3;

test('R320 sıralama: hacim ≥15M ve r24>0 olanlar büyükten küçüğe ilk 12; en az 18 geçerli; genel özellikler', () => {
  const rows = Array.from({ length: 30 }, (_, i) => ({ sym: 'C' + i + 'USDT', r24: (i - 10) / 100, qv24: i === 29 ? 1e6 : 20e6 }));
  const r = T6.siralaSaat(rows);
  assert.equal(r.top.length, 12);
  assert.equal(r.top[0], 'C28USDT', 'C29 hacim 15M altında (geçersiz)');
  assert.equal(r.nval, 29);
  assert.equal(r.genel.r24_s1, 0.18); assert.equal(r.genel.r24_s6, 0.13); assert.equal(r.genel.r24_s12, 0.07);
  assert.equal(r.genel.genislik, 18 / 29); assert.equal(r.genel.r24_10_sayi, 8); assert.equal(r.genel.ortanca_r24, 0.04);
  assert.equal(T6.siralaSaat(rows.slice(0, 17)), null, '18 geçerli sembol yoksa sıralama yok');
});

test('R320 ardışık süre (hazirla.py kosu): kayıt eksikse zincir kopar; önceki sıra', () => {
  const s = { 10: { top: ['A', 'B'] }, 11: { top: ['B', 'A'] }, 12: { top: ['X', 'Y', 'Z', 'Q', 'W', 'E', 'A'] }, 13: { top: ['A'] } };
  assert.equal(T6.kosu(s, 'A', 13, 12), 4);
  assert.equal(T6.kosu(s, 'A', 13, 6), 1, '12. saatte 7. sıra: Top 6 zinciri koptu');
  assert.equal(T6.kosu({ 13: { top: ['A'] }, 11: { top: ['A'] } }, 'A', 13, 12), 1, '12. saat kaydı yok');
  assert.equal(T6.siraOf(s, 'A', 12), 7); assert.equal(T6.siraOf(s, 'A', 9), 0);
});

test('R320 simülasyon karşılığı: stop / hedef / tasfiye boşluğu / süre (saglamlik.py simx sırası)', () => {
  const m = rows => new Map(rows.map((r, i) => [100 + i, r]));
  // SHORT, giriş 100: stop 107, hedef 86
  assert.deepEqual(T6.simSonuc(m([[100, 101, 99, 100], [100, 108, 99, 106]]), 'SHORT', 100).neden, 'STOP');
  assert.equal(T6.simSonuc(m([[100, 101, 99, 100], [100, 108, 99, 106]]), 'SHORT', 100).getiri, -0.07);
  assert.equal(T6.simSonuc(m([[100, 101, 85, 90]]), 'SHORT', 100).neden, 'HEDEF');
  assert.equal(T6.simSonuc(m([[100, 101, 85, 90]]), 'SHORT', 100).getiri, 0.14);
  const gap = T6.simSonuc(m([[100, 101, 99, 100], [109, 110, 108, 109]]), 'SHORT', 100);
  assert.equal(gap.neden, 'TASFIYE'); assert.equal(gap.getiri, -0.10);
  const sure = T6.simSonuc(m(Array.from({ length: 48 }, () => [100, 101, 99, 98])), 'SHORT', 100);
  assert.equal(sure.neden, 'SURE'); assert.equal(sure.getiri, 0.02); assert.equal(sure.saat, 47); assert.equal(sure.net, 0.017);
  assert.equal(T6.simSonuc(m([[100, 112, 99, 111]]), 'LONG', 100).getiri, 0.11, 'LONG hedefe varmadı, tek mumda süre dolmadı: kapanış');
});

function sahteSpawn(cikti) {
  return (py, args) => {
    const ch = new EventEmitter(); ch.kill = () => {};
    const cf = args[args.indexOf('--cikti') + 1], gf = args[args.indexOf('--girdi') + 1];
    setImmediate(() => { const g = JSON.parse(fs.readFileSync(gf, 'utf8')); fs.writeFileSync(cf, JSON.stringify(typeof cikti === 'function' ? cikti(g) : cikti)); ch.emit('exit', 0); });
    return ch;
  };
}
function sahteVeri(h) {
  const syms = Array.from({ length: 25 }, (_, i) => 'S' + i + 'USDT').concat('BTCUSDT');
  const ticker = syms.map((s, i) => ({ symbol: s, priceChangePercent: 30 - i, quoteVolume: 50e6, updatedAt: 0 }));
  const restGet = async (ep, p) => {
    if (ep === '/fapi/v1/exchangeInfo') return { symbols: syms.map(s => ({ symbol: s, status: 'TRADING', contractType: 'PERPETUAL', quoteAsset: 'USDT', onboardDate: 1.6e12 })) };
    if (ep === '/fapi/v1/klines') { // kapanış saatte (30 - sıra) × 1e-4 büyür: 24 sa getirisi tickerdeki sırayla aynı
      const n = Number(p.limit), i = Math.max(0, syms.indexOf(p.symbol)), g = (30 - i) * 1e-4;
      return Array.from({ length: n + 1 }, (_, k) => { const hh = h - n + 1 + k, c = String(1 + g * (hh - h + 500)); return [hh * HOUR, c, c, c, c, '0', 0, '30000000', 0, '0', '15000000']; }); }
    if (ep === '/fapi/v1/fundingRate') return [{ fundingTime: (h - 3) * HOUR, fundingRate: '0.0001' }];
    throw new Error('beklenmeyen ' + ep);
  };
  return { syms, ticker, restGet };
}

test('R320 saatlik akış: sıralama + geçmiş doldurma + Python seçimi; seçim penceresi; işleme ve pencere kaçması', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'top6-r320-'));
  const h = 499277, saatBasi = (h + 1) * HOUR;
  const v = sahteVeri(h); let girdi = null, now = saatBasi + 5000;
  const m = T6.createTop6Model({ kok: dir, dataDir: dir, autoTimers: false, clock: () => now, bekle: async () => {}, python: 'py',
    tickerRows: () => v.ticker.map(x => ({ ...x, updatedAt: now })),
    spawnFn: sahteSpawn(g => { girdi = g; return { ok: true, saat: g.saat, adaylar: [{ sym: 'S3USDT', sira: 4, side: 'SHORT', puan: 0.011, tahminL: -0.01, tahminS: 0.014, gbmL: 0, gbmS: 0.012, cnnL: 0, cnnS: 0.016, eksikOzellik: 0, giris: 1 }],
      secim: { sym: 'S3USDT', sira: 4, side: 'SHORT', puan: 0.011, gbmS: 0.012, cnnS: 0.016, giris: 1 } }; }) });
  m.bagla({ restGet: v.restGet });
  const k = await m.tick(now);
  assert.equal(k.durum, 'HAZIR'); assert.equal(k.secim.sym, 'S3USDT');
  assert.equal(girdi.saat, h); assert.equal(girdi.adaylar.length, 12); assert.equal(girdi.adaylar[0].sym, 'S0USDT');
  assert.equal(girdi.adaylar[0].top12_sure, 121, 'geçmiş 120 saat mumdan + bu saat tickerden');
  assert.equal(girdi.mumlar.BTCUSDT.length, 1000, 'açık mum (saat h+1) atılır');
  assert.ok(girdi.mumlar.BTCUSDT.every(r => Math.floor(r[0] / HOUR) <= h));
  assert.equal(m.durum(now).siraGecmisi.eksikSon120, 0);
  const s = m.secimAl(now);
  assert.equal(s.sym, 'S3USDT'); assert.equal(s.side, 'SHORT'); assert.equal(s.girisSaat, h + 1);
  assert.equal(await m.tick(now + 1000), null, 'aynı saat ikinci kez hesaplanmaz');
  m.deneme(h, 'SPARTACUS_SPREAD_TOO_WIDE');
  now = saatBasi + 15 * 60e3;
  assert.equal(m.secimAl(now), null, '15 dk giriş penceresi kaçtı');
  assert.equal(m.durum(now).bekleyen.durum, 'PENCERE_KACTI');
  assert.equal(m.durum(now).bekleyen.sonuc.neden, 'SPARTACUS_SPREAD_TOO_WIDE');
  // kalıcı durum diske yazıldı ve geri okunur
  const m2 = T6.createTop6Model({ kok: dir, dataDir: dir, autoTimers: false, clock: () => now });
  assert.equal(m2.durum(now).son.saat, h);
});

test('R320 Python hatası: seçim yok, 1 dk sonra en çok 3 deneme', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'top6-r320-h-'));
  const h = 499300, saatBasi = (h + 1) * HOUR, v = sahteVeri(h); let now = saatBasi + 4000, n = 0;
  const m = T6.createTop6Model({ kok: dir, dataDir: dir, autoTimers: false, clock: () => now, bekle: async () => {}, python: 'py',
    tickerRows: () => v.ticker.map(x => ({ ...x, updatedAt: now })), spawnFn: sahteSpawn(() => { n++; return { ok: false, hata: 'ValueError: deneme' }; }) });
  m.bagla({ restGet: v.restGet });
  assert.equal((await m.tick(now)).durum, 'HATA');
  assert.equal(await m.tick(now + 30e3), null, '1 dk dolmadan yeniden denenmez');
  now += 61e3; await m.tick(now); now += 61e3; await m.tick(now); now += 61e3; await m.tick(now);
  assert.equal(n, 3); assert.equal(m.secimAl(now), null);
});

test('R320 karne + oto durdurma: 40 işlemde ortalama eksi → durur; kullanıcı kapatıp açınca sıfırlanır', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'top6-r320-k-'));
  let now = Date.parse('2026-12-20T10:00:00Z');
  const m = T6.createTop6Model({ kok: dir, dataDir: dir, autoTimers: false, clock: () => now });
  for (let i = 0; i < 39; i++) m.lotKapandi({ id: 'x' + i, sym: 'AUSDT', side: 'SHORT', saat: 1, entry: 1, qty: 500, netUsd: -1, entryAt: new Date(now).toISOString(), exitAt: new Date(now + i).toISOString(), why: 'STOP', marginQuote: 50 });
  assert.equal(m.durum(now).durduruldu, null);
  m.lotKapandi({ id: 'x39', sym: 'AUSDT', side: 'SHORT', saat: 1, entry: 1, qty: 500, netUsd: -1, exitAt: new Date(now + 40).toISOString() });
  assert.equal(m.durum(now).durduruldu.n, 40); assert.equal(m.durum(now).durduruldu.ortNetPct, -0.002);
  assert.equal(m.lotKapandi({ id: 'x39' }), false, 'aynı işlem iki kez yazılmaz');
  const k = m.durum(now).karne; assert.equal(k.n, 40); assert.equal(k.netUsd, -40); assert.equal(k.ortanca, -1);
  now += 1000; assert.equal(m.kapaliGordu(), true); assert.equal(m.durum(now).durduruldu, null);
});

// --- SPARTACUS bağlantısı (sahte borsa) ---
function spFixture({ mmr = 0.025, brMax = 20, maxPositions = 1, secim = null } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r320-'));
  const at = Date.parse('2026-12-16T10:00:05Z');
  writeConfig(root, { test: false, live: true, marginQuote: 56, leverage: 10, maxPositions, entryMode: 'MARKET', jevEnabled: true });
  let offset = 0; const calls = [], stops = [], isle = [], kapanan = [];
  const cur = { bid: 1.9999, ask: 2.0001, bq: 1e5, aq: 1e5 };
  let sec = secim || { sym: 'ARKUSDT', side: 'SHORT', puan: 0.011, sira: 4, saat: Math.floor(at / HOUR) - 1, girisSaat: Math.floor(at / HOUR), gbm: 0.01, cnn: 0.012, modelFiyat: 2 };
  const model = { bagla() {}, secimAl: () => sec, isle: (saat, r) => { isle.push({ saat, r }); sec = null; }, deneme() {}, kapaliGordu() {}, lotKapandi: r => kapanan.push(r), durum: () => ({ surum: 'R2544.320' }) };
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => at + offset, autoTimers: false, armed: () => true, testMode: () => false,
    fetchBook: async () => ({ ...cur }), credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }), top6Model: model,
    transport: {
      async _fetchJson(method, endpoint, { params = {} } = {}) {
        calls.push({ method, endpoint, params: { ...params } });
        if (endpoint === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: params.symbol || 'ARKUSDT', filters: [
          { filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.0001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] },
          { symbol: 'BBBUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.0001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] },
          { symbol: 'CCCUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.0001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (endpoint === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ bracket: 1, initialLeverage: brMax, notionalCap: 5000, notionalFloor: 0, maintMarginRatio: mmr }] }];
        if (endpoint === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
        if (endpoint === '/fapi/v1/positionSide/dual') return { dualSidePosition: false };
        if (endpoint === '/fapi/v1/order' && method === 'POST') return { symbol: params.symbol, orderId: 900 + calls.length, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: params.side === 'SELL' ? String(cur.bid) : String(cur.ask) };
        if (endpoint === '/fapi/v1/userTrades') return [];
        return {};
      },
      async cancelAlgoOrder() { return { ok: true }; },
      async placeRunnerStop(stop) { stops.push(stop); return { ok: true, algoId: 70 + stops.length }; }
    }
  });
  return { sp, root, calls, stops, isle, kapanan, cur, setSec: s => { sec = s; }, ileri: ms => { offset += ms; }, at };
}

test('R320 SPARTACUS: seçim 50 $ × 10x MARKET ile açılır; stop %7 / hedef %14 / 48 sa; JEV sorulmaz; SPARTACUS lot sınırına sayılmaz', async () => {
  const f = spFixture();
  const cfg = readConfig(f.root); assert.equal(cfg.top6Model, true); assert.equal(cfg.top6ModelMarj, 50);
  const r = await f.sp._test.top6ModelTick();
  assert.equal(r.ok, true, JSON.stringify(r));
  const lot = f.sp._test.lotlar()[0];
  assert.equal(lot.lane, 'TOP6_MODEL'); assert.equal(lot.side, 'SHORT'); assert.equal(lot.leverage, 10); assert.equal(lot.marginQuote, 50);
  const o = f.calls.find(c => c.endpoint === '/fapi/v1/order' && c.method === 'POST');
  assert.equal(o.params.type, 'MARKET'); assert.equal(Number(o.params.quantity), Math.floor(500 / 1.9999));
  assert.equal(f.calls.find(c => c.endpoint === '/fapi/v1/leverage').params.leverage, '10');
  assert.equal(f.stops[0].triggerPrice, 2.1399, 'SHORT stop = dolum × 1,07 (yukarı yuvarlanır)');
  assert.equal(lot.targetPx, 1.7199, 'hedef = dolum × 0,86');
  assert.equal(lot.top6Model.sureSonuAt, (Math.floor(f.at / HOUR)) * HOUR + 48 * HOUR);
  assert.equal(f.isle[0].r.ok, true);
  assert.equal(f.sp._test.normalLotSayisi(), 0, 'SPARTACUS maxPositions=1 diğer ajanlara açık kalır');
  assert.equal(f.sp._test.top6LotSayisi(), 1);
  // aynı coin ikinci kez yok; 2 lot doluysa o saat atlanır
  f.setSec({ sym: 'ARKUSDT', side: 'LONG', puan: 0.02, sira: 1, saat: 5, girisSaat: 6 });
  assert.equal((await f.sp._test.top6ModelTick()).reason, 'TOP6_AYNI_COIN_ACIK');
  f.setSec({ sym: 'BBBUSDT', side: 'LONG', puan: 0.02, sira: 1, saat: 6, girisSaat: Math.floor(f.at / HOUR) });
  assert.equal((await f.sp._test.top6ModelTick()).ok, true);
  f.setSec({ sym: 'CCCUSDT', side: 'LONG', puan: 0.02, sira: 1, saat: 7, girisSaat: Math.floor(f.at / HOUR) });
  assert.equal((await f.sp._test.top6ModelTick()).reason, 'TOP6_LOT_DOLU');
  assert.equal(f.isle.at(-1).r.reason, 'TOP6_LOT_DOLU', 'kalıcı neden: o saat işlenir');
});

test('R320 SPARTACUS: tasfiye stoptan önce gelecekse (kademe MMR) girmez; Binance sınırı 10x altındaysa o sınır', async () => {
  const f = spFixture({ mmr: 0.04 });
  const r = await f.sp._test.top6ModelTick();
  assert.equal(r.reason, 'SPARTACUS_STOP_LIQ_TOO_CLOSE'); assert.equal(f.isle[0].r.reason, 'SPARTACUS_STOP_LIQ_TOO_CLOSE');
  assert.equal(f.calls.some(c => c.endpoint === '/fapi/v1/order'), false);
  const g = spFixture({ brMax: 8, mmr: 0.01 });
  assert.equal((await g.sp._test.top6ModelTick()).ok, true);
  assert.equal(g.sp._test.lotlar()[0].leverage, 8); assert.equal(g.sp._test.lotlar()[0].marginQuote, 50, 'marj küçülmez');
});

test('R320 SPARTACUS: kapalıyken seçim işlenmez; geçici engel pencere içinde yeniden denenir', async () => {
  const f = spFixture();
  f.sp.setConfig({ top6Model: false });
  assert.equal(await f.sp._test.top6ModelTick(), null); assert.equal(f.isle.length, 0);
  f.sp.setConfig({ top6Model: true, live: false });
  assert.equal((await f.sp._test.top6ModelTick()).reason, 'TOP6_KAPALI'); assert.equal(f.isle.length, 0, 'geçici: işlenmez');
  f.sp.setConfig({ live: true });
  assert.equal(await f.sp._test.top6ModelTick(), null, '15 sn dolmadan yeniden denenmez');
  f.ileri(16e3);
  assert.equal((await f.sp._test.top6ModelTick()).ok, true);
});

test('R320 SPARTACUS yönetim: yalnız hedef / 48 saat; erken iptal ve kâr yönetimi dokunmaz; karne çağrılır', async () => {
  const f = spFixture();
  await f.sp._test.top6ModelTick();
  const lot = f.sp._test.lotlar()[0];
  Object.assign(lot, { curPct: -0.05, bestPct: 0, priceAt: f.at, curPx: 2.1 }); // -0,71R: normal lot erken iptal edilirdi
  assert.equal(await f.sp._test.top6Yonet(lot), null);
  assert.equal(f.sp._test.lotlar().length, 1);
  lot.curPct = 0.1401;
  const kap = await f.sp._test.top6Yonet(lot);
  assert.equal(kap.ok !== false, true);
  assert.equal(f.kapanan.length, 1); assert.equal(f.kapanan[0].why, 'TOP6_HEDEF'); assert.equal(f.kapanan[0].top6Model.saat, f.kapanan[0].saat);
  f.setSec({ sym: 'BBBUSDT', side: 'LONG', puan: 0.02, sira: 1, saat: 9, girisSaat: Math.floor(f.at / HOUR) });
  await f.sp._test.top6ModelTick();
  const l2 = f.sp._test.lotlar()[0]; f.ileri(48 * HOUR);
  assert.equal(f.sp._test.top6SureDoldu(l2), true);
  await f.sp._test.top6Yonet(l2);
  assert.equal(f.kapanan[1].why, 'TOP6_SURE');
});

test('R320 çekirdek yeniden açılınca TOP6 lotu etiketiyle geri yüklenir (normal yönetime düşmez)', async () => {
  const f = spFixture();
  assert.equal((await f.sp._test.top6ModelTick()).ok, true);
  const sp2 = createSpartacus({ root: f.root, dataDir: path.join(f.root, 'data'), clock: () => f.at, autoTimers: false, armed: () => true, testMode: () => false,
    fetchBook: async () => ({ ...f.cur }), credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }), top6Model: null, transport: { async _fetchJson() { return {}; } } });
  const l = sp2._test.lotlar()[0];
  assert.equal(l.sym, 'ARKUSDT'); assert.equal(typeof l.top6Model.sureSonuAt, 'number');
  assert.equal(sp2._test.top6LotSayisi(), 1); assert.equal(sp2._test.normalLotSayisi(), 0);
});

test('R320 kaynak denetimi: JEV yönetimi dışı, kurulum listeleri, Office düğmesi ve marj alanı', () => {
  const src = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const sp = src('spartacus.js');
  assert.match(sp, /if \(l\.status !== 'OPEN' \|\| l\.top6Model\) return false;/);
  assert.match(sp, /if \(l\.top6Model\) \{ await top6Yonet\(l\)/);
  assert.equal((sp.match(/if \(l\.top6Model\) \{ await top6Yonet\(l\)/g) || []).length, 2, 'yönetim döngüsü + arena döngüsü');
  assert.ok(src('manage.ps1').includes("'top6-model.js'"));
  assert.ok(src('jev-brain/JEV-DEPLOY.ps1').includes("'top6-model.js'"));
  assert.match(src('server.js'), /'roiAvci','top6Model','top6ModelMarj'/);
  assert.match(src('office-dashboard/office-server.js'), /'roiAvci', 'top6Model'[^\]]*\]\) if \(typeof b\[k\] === 'boolean'\)/);
  assert.match(src('office-dashboard/office-server.js'), /'liveLossLimitUsd', 'top6ModelMarj'\]/);
  const html = src('office-dashboard/public/office.html');
  assert.match(html, /id="spBtnTop6"/); assert.match(html, /id="spTop6Marj"/); assert.match(html, /top6ModelMarj:Number\(document\.getElementById\('spTop6Marj'\)/);
  assert.doesNotMatch(src('top6-model.js'), /fetch\(/, 'ağ çağrısı yalnız çekirdeğin hız sınırlı kanalından (restGet)');
  assert.doesNotMatch(src('top6-model/top6_model.py'), /urllib|requests|http\.client|socket/, 'yan servis ağa çıkmaz');
});
