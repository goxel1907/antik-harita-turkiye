'use strict';
// R2544.315 ROI AVCI. Sahte borsa: yalnız uydurma anahtarlar, gerçek ağ yok.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R = require('../roi-avci');
const { createSpartacus, writeConfig, buildRoiAvciPlan } = require('../spartacus');
const root = path.join(__dirname, '..');
const src = f => fs.readFileSync(path.join(root, f), 'utf8');

// --- ROI motoru (Gemini/ChatGPT beklentileri) ---
test('R315 plan: SHORT iğne +%1,2 → 20x, stop ROI ≤ %46, hedef ROI ≥ %50, tasfiye stoptan sonra, 3 kademe', () => {
  const p = R.planHesapla({ side: 'SHORT', px: 100, ignePx: 101.2, a60: 0.09, sigma5: 0.004, cift: true });
  assert.equal(p.ok, true, JSON.stringify(p));
  assert.equal(p.L, 20);
  assert.ok(p.L >= 10 && p.L <= 20);
  assert.ok(p.Rs <= 0.46, 'stop ROI ' + p.Rs);
  assert.ok(p.Rt >= 0.50, 'hedef ROI ' + p.Rt);
  assert.ok(p.stopPx > 101.2, 'stop iğnenin ötesinde');
  const liqUzak = 1 / p.L - R.ROI_AVCI.bakimMarji;
  assert.ok(liqUzak > p.ds + 0.01, 'tasfiye stoptan sonra (bakım marjı dahil)');
  assert.equal(p.kademeler.length, 3);
  assert.deepEqual(p.kademeler.map(k => k.pay), [0.25, 0.45, 0.30]);
  assert.ok(p.kademeler[0].roi >= 0.25 && p.kademeler[0].roi <= 0.35);
  assert.ok(p.kademeler[2].roi > p.kademeler[1].roi && p.kademeler[1].roi > p.kademeler[0].roi);
  assert.ok(p.kademeler.every(k => k.px < 100), 'SHORT hedefleri girişin altında');
});

test('R315 plan: iğneden %7 uzakta giriş KOVALAMA ile reddedilir; iğne ters taraftaysa red', () => {
  assert.deepEqual(R.planHesapla({ side: 'SHORT', px: 100, ignePx: 107, a60: 0.1 }), { ok: false, neden: 'KOVALAMA' });
  assert.deepEqual(R.planHesapla({ side: 'SHORT', px: 100, ignePx: 99, a60: 0.1 }), { ok: false, neden: 'IGNE_TERS_TARAFTA' });
  assert.deepEqual(R.planHesapla({ side: 'LONG', px: 100, ignePx: 101, a60: -0.1 }), { ok: false, neden: 'IGNE_TERS_TARAFTA' });
});

test('R315 plan: kaldıraç 10x tabanı; 10x\'te stop ROI %46\'yı aşarsa açılmaz; Binance sınırı 10x altındaysa aşılmaz', () => {
  const genis = R.planHesapla({ side: 'LONG', px: 100, ignePx: 95.5, a60: -0.1 });
  assert.deepEqual(genis, { ok: false, neden: 'STOP_ROI_TAVANI' });
  const orta = R.planHesapla({ side: 'LONG', px: 100, ignePx: 96.2, a60: -0.1 });
  assert.equal(orta.ok, true);
  assert.equal(orta.L, 10);
  assert.ok(orta.Rs <= 0.46);
  const br = R.planHesapla({ side: 'LONG', px: 100, ignePx: 98.5, a60: -0.1, bracketMax: 8 });
  assert.equal(br.ok, true);
  assert.ok(br.L <= 8, 'Binance izni: ' + br.L);
  for (let ig = 100.3; ig < 106; ig += 0.25) for (const sg of [0, 0.003, 0.01]) {
    const p = R.planHesapla({ side: 'SHORT', px: 100, ignePx: ig, a60: 0.08, sigma5: sg });
    if (!p.ok) continue;
    assert.ok(p.L >= 10 && p.L <= 20, 'kaldıraç ' + p.L);
    assert.ok(p.Rs <= 0.46, 'stop ROI ' + p.Rs);
    assert.ok(1 / p.L - R.ROI_AVCI.bakimMarji > p.ds, 'tasfiye stoptan önce: L ' + p.L + ' ds ' + p.ds);
  }
});

test('R315 merdiven miktarları: Binance adımı; 3 → 2 → 1 parça, toplam korunur', () => {
  assert.deepEqual(R.merdivenMiktarlari(0.002, 0.001, 0.001), [0.001, 0.001]);
  assert.deepEqual(R.merdivenMiktarlari(0.001, 0.001, 0.001), [0.001]);
  assert.deepEqual(R.merdivenMiktarlari(0.0005, 0.001, 0.001), []);
  const q = R.merdivenMiktarlari(8, 0.001, 0.001);
  assert.deepEqual(q, [2, 3.6, 2.4]);
  const t = R.merdivenMiktarlari(1.237, 0.001, 0.001);
  assert.equal(t.length, 3);
  assert.equal(Number(t.reduce((a, b) => a + b, 0).toFixed(3)), 1.237);
  const tam = R.merdivenMiktarlari(37, 1, 1);
  assert.equal(tam.reduce((a, b) => a + b, 0), 37);
  assert.ok(tam.every(x => Number.isInteger(x)));
});

// --- Tetik durum makinesi ---
function mumlar(d = 1, hacimSon = 1000) { // d=1 yukarı pompa (SHORT kurulumu), d=-1 aşağı çöküş (LONG kurulumu)
  const T0 = Date.parse('2026-12-15T09:00:00Z'), k = [];
  const f = p => 100 + d * (p - 100);
  for (let i = 0; i < 80; i++) {
    let o, c, h, l;
    if (i < 20) { o = c = 100; h = 100.2; l = 99.8; }
    else if (i < 75) { o = 100 + 8 * (i - 20) / 55; c = 100 + 8 * (i - 19) / 55; h = Math.max(o, c) + 0.1; l = Math.min(o, c) - 0.1; }
    else if (i < 79) { o = 108; c = 108; h = 108.5; l = 107.5; }
    else { o = 108; c = 109.5; h = 110; l = 107.9; }
    const [O, C, H, L] = [f(o), f(c), d > 0 ? f(h) : f(l), d > 0 ? f(l) : f(h)];
    k.push({ openTime: T0 + i * 60000, closeTime: T0 + i * 60000 + 59999, open: O, close: C, high: H, low: L, volume: 10, quoteVolume: i === 79 ? hacimSon : 1000, takerBuyQuote: 500 });
  }
  return { k, T: T0 + 80 * 60000 + 5000 };
}
const snap = ({ br = 0.5, n = 40, likit = 0, yon = 'SHORT', age = 0 } = {}) => ({
  ageMs: age,
  orderFlow: { windows: { '60s': { trades: n, buyRatio: br } } },
  observedLiquidations: { windowMs: 900000, shortLiquidatedQuote: yon === 'SHORT' ? 60000 : 0, longLiquidatedQuote: yon === 'LONG' ? 60000 : 0,
    velocity: { '60s': { shortQuote: yon === 'SHORT' ? likit : 0, longQuote: yon === 'LONG' ? likit : 0 } }, cascade: { available: false } } // market.js gerçek şekli
});

test('R315 tetik SHORT: gerilim → süpürme + tasfiye patlaması → geri yutma → akış dönüşü; bir kez ateşler', () => {
  const { k, T } = mumlar(1);
  const st = {};
  const a = R.tetikDegerlendir(st, { sym: 'XUSDT', now: T, mid: 109.5, k1: k, snap: snap({ br: 0.7, likit: 50000 }) });
  assert.equal(a.triggered, false);
  assert.equal(a.durum, 'GERI_YUTMA_BEKLENIYOR');
  assert.equal(st.supurme.yon, 'SHORT');
  assert.equal(st.supurme.uc, 110);
  const b = R.tetikDegerlendir(st, { sym: 'XUSDT', now: T + 20000, mid: 108, k1: k, snap: snap({ br: 0.62 }) });
  assert.equal(b.durum, 'AKIS_BEKLENIYOR');
  const c = R.tetikDegerlendir(st, { sym: 'XUSDT', now: T + 40000, mid: 108, k1: k, snap: snap({ br: 0.40 }) });
  assert.equal(c.triggered, true, JSON.stringify(c));
  assert.equal(c.side, 'SHORT');
  assert.equal(c.agent, 'ROI_AVCI');
  assert.equal(c.trigger, 'AVCI_SUPURME_GERI_YUTMA');
  assert.equal(c.roi.ignePx, 110);
  assert.equal(c.roi.cift, true, 'tasfiye + güçlü akış');
  assert.ok(c.roi.a60 >= 0.075);
  const d = R.tetikDegerlendir(st, { sym: 'XUSDT', now: T + 42000, mid: 108, k1: k, snap: snap({ br: 0.40 }) });
  assert.equal(d.triggered, false);
  assert.equal(d.durum, 'BEKLIYOR', 'R316 iki fazlı mühür: JEV hükmü öncesi BEKLIYOR kalır, tetikTaze yeniden dener');
  // 45 sn içinde taze tetik; geri yutma bozulursa (fiyat seviyenin üstüne döndü) düşer; ömür bitince düşer; mühürlenince ATESLENDI olur
  assert.equal(R.tetikTaze(st, T + 60000, 108).side, 'SHORT');
  assert.equal(R.tetikTaze(st, T + 60000, 108.9), null);
  assert.equal(R.tetikTaze(st, T + 90000, 108), null);
  assert.equal(R.tetikMuhurle(st, 'JEV_KARAR', T + 61000), true);
  assert.equal(R.tetikDegerlendir(st, { sym: 'XUSDT', now: T + 62000, mid: 108, k1: k, snap: snap({ br: 0.40 }) }).durum, 'ATESLENDI');
});

test('R315 tetik LONG ayna: aşağı süpürme + long tasfiyesi + alış akışı → LONG', () => {
  const { k, T } = mumlar(-1);
  const st = {};
  R.tetikDegerlendir(st, { sym: 'YUSDT', now: T, mid: 90.5, k1: k, snap: snap({ br: 0.3, likit: 50000, yon: 'LONG' }) });
  assert.equal(st.supurme.yon, 'LONG');
  const c = R.tetikDegerlendir(st, { sym: 'YUSDT', now: T + 30000, mid: 92, k1: k, snap: snap({ br: 0.58, yon: 'LONG' }) });
  assert.equal(c.triggered, true, JSON.stringify(c));
  assert.equal(c.side, 'LONG');
  assert.equal(c.roi.ignePx, 90);
  assert.equal(c.roi.cift, false, 'akış 0,58 güçlü değil, hacim doruğu yok');
});

test('R315 tetik kanıtsız ateşlemez; bayat akış ateşlemez; hacim doruğu tek başına kanıttır', () => {
  const { k, T } = mumlar(1);
  const st1 = {};
  R.tetikDegerlendir(st1, { sym: 'X', now: T, mid: 109.5, k1: k, snap: snap({ br: 0.7 }) });
  assert.equal(R.tetikDegerlendir(st1, { sym: 'X', now: T + 30000, mid: 108, k1: k, snap: snap({ br: 0.4 }) }).durum, 'KANIT_BEKLENIYOR');
  const st2 = {};
  R.tetikDegerlendir(st2, { sym: 'X', now: T, mid: 109.5, k1: k, snap: snap({ br: 0.7, likit: 50000 }) });
  assert.equal(R.tetikDegerlendir(st2, { sym: 'X', now: T + 30000, mid: 108, k1: k, snap: snap({ br: 0.4, age: 20000 }) }).durum, 'AKIS_BEKLENIYOR');
  const h = mumlar(1, 5000);
  const st3 = {};
  R.tetikDegerlendir(st3, { sym: 'X', now: h.T, mid: 109.5, k1: h.k, snap: snap({ br: 0.7 }) });
  const t3 = R.tetikDegerlendir(st3, { sym: 'X', now: h.T + 30000, mid: 108, k1: h.k, snap: snap({ br: 0.44 }) });
  assert.equal(t3.triggered, true);
  assert.equal(t3.roi.kanit.hacim, true);
  // gerilim yoksa süpürme sayılmaz
  const sakin = mumlar(1).k.map(c => ({ ...c, open: 100, close: 100, high: 100.3, low: 99.7 }));
  assert.equal(R.tetikDegerlendir({}, { sym: 'X', now: T, mid: 100.5, k1: sakin, snap: snap({ likit: 50000 }) }).durum, 'GERILIM_YOK');
});

// --- Yönetim kararı ---
test('R315 yönetim: K1 → %25 + stop +%4 ROI; K2 → %45 + stop K1; K3 hedefte kapat; iz süren; 4 saat sınırı', () => {
  const p = R.planHesapla({ side: 'SHORT', px: 100, ignePx: 101.2, a60: 0.09, sigma5: 0.004, cift: true });
  const lot = { side: 'SHORT', entryPrice: 100, leverage: p.L, openedAt: 0, bestPct: 0, curPct: 0, roiAvci: { adim: 0, kademeler: p.kademeler, enUzunMs: p.enUzunMs } };
  assert.equal(R.yonetimKarari(lot, 1000), null);
  lot.bestPct = p.kademeler[0].m; lot.curPct = lot.bestPct;
  const k1 = R.yonetimKarari(lot, 1000);
  assert.equal(k1.tip, 'KADEME'); assert.equal(k1.adim, 1); assert.equal(k1.pay, 0.25);
  assert.ok(Math.abs(k1.stopPct * p.L - 0.04 - 0.0011 * p.L) < 1e-9, 'stop +%4 ROI + ücret');
  lot.roiAvci.adim = 1;
  assert.equal(R.yonetimKarari(lot, 1000), null);
  lot.bestPct = p.kademeler[1].m; lot.curPct = lot.bestPct;
  const k2 = R.yonetimKarari(lot, 1000);
  assert.equal(k2.adim, 2); assert.equal(k2.stopPct, p.kademeler[0].m);
  lot.roiAvci.adim = 2; lot.bestPct = p.kademeler[1].m + 0.01; lot.curPct = p.kademeler[1].m;
  const iz = R.yonetimKarari(lot, 1000);
  assert.equal(iz.tip, 'IZ');
  assert.ok(iz.stopPct > p.kademeler[0].m && iz.stopPct < lot.bestPct);
  lot.curPct = p.kademeler[2].m;
  assert.deepEqual(R.yonetimKarari(lot, 1000), { tip: 'KAPAT', neden: 'ROI_HEDEF' });
  assert.deepEqual(R.yonetimKarari({ ...lot, curPct: 0 }, 4 * 3600e3), { tip: 'KAPAT', neden: 'ROI_SURE' });
});

// --- Gerçek emir yolu (sahte borsa) ---
function fixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r315-roi-'));
  const dataDir = path.join(dir, 'data');
  const at = Date.parse('2026-12-15T10:20:00+03:00');
  const policy = writeConfig(dir, { commanderScan: true, test: true, live: true, marginQuote: 40, leverage: 10, entryMode: 'MARKET', makerGiris: false, kovalamaFreni: false });
  const plan = buildRoiAvciPlan({ sym: 'SOLUSDT', book: { bid: 100, ask: 100.01 }, cfg: { ...policy, longEnabled: true, shortEnabled: true },
    arenaSignal: { side: 'SHORT', trigger: 'AVCI_SUPURME_GERI_YUTMA', roi: { ignePx: 101.2, seviye: 100.6, a60: 0.09, sigma5: 0.004, cift: true } }, closedAt: at - 300001 })[0];
  const cur = { bid: 100, ask: 100.01 };
  let offset = 0, pos = 0, seq = 0;
  const calls = [], stops = [];
  const opts = {
    root: dir, dataDir, clock: () => at + offset, autoTimers: false, armed: () => true,
    fetchBook: async () => ({ ...cur, bq: 100, aq: 100 }), streamSnapshotOf: () => ({ symbol: 'SOLUSDT', ...cur, ageMs: 0 }), testMode: () => false,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    bekle: ms => new Promise(r => setImmediate(() => { offset += ms; r(); })),
    transport: {
      async _fetchJson(method, endpoint, { params = {} } = {}) {
        calls.push({ method, endpoint, params: { ...params } });
        if (endpoint === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'SOLUSDT', filters: [
          { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (endpoint === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
        if (endpoint === '/fapi/v1/order' && method === 'POST') {
          const q = Number(params.quantity), id = 900 + seq++;
          const sat = params.side === 'SELL', fiyat = sat ? cur.bid : cur.ask;
          pos += (sat ? -1 : 1) * q;
          return { symbol: 'SOLUSDT', clientOrderId: params.newClientOrderId, orderId: id, status: 'FILLED', executedQty: String(q), avgPrice: String(fiyat) };
        }
        if (endpoint === '/fapi/v3/positionRisk') return pos ? [{ symbol: 'SOLUSDT', positionSide: 'BOTH', positionAmt: String(Number(pos.toPrecision(12))) }] : [];
        if (endpoint === '/fapi/v1/userTrades') return [];
        return {};
      },
      async cancelAlgoOrder() { return { ok: true }; },
      async placeRunnerStop(stop) { stops.push({ ...stop }); return { ok: true, algoId: 70 + stops.length }; }
    }
  };
  const permit = { mode: 'LIVE', policy, top3Arena: true };
  return { opts, plan, cur, calls, stops, permit, advance: ms => { offset += ms; }, now: () => at + offset, pos: () => pos };
}
const reducePosts = f => f.calls.filter(c => c.method === 'POST' && c.endpoint === '/fapi/v1/order' && c.params.reduceOnly === 'true');

test('R315 emir yolu: ROI lotu motor kaldıracıyla açılır (20x, Top-3 %21 tavanı 11x değil), merdiven lota yazılır', async () => {
  const f = fixture();
  assert.equal(f.plan.top3Agent, 'ROI_AVCI');
  assert.equal(f.plan.safeLev, 20);
  const sp = createSpartacus(f.opts);
  const r = await sp.openLot({ cand: { ...f.plan }, book: { bid: 100, ask: 100.01 }, signalClosedAt: f.plan.closedAt, entryStyle: 'MARKET_NOW', leverageWant: 20, commanderPermit: f.permit });
  assert.equal(r.ok, true, JSON.stringify(r));
  const lot = [...sp._test.lots.values()][0];
  assert.equal(lot.leverage, 20);
  assert.equal(lot.marginQuote, 40, 'marj kullanıcının rakamı');
  assert.equal(lot.qty, 8, '40 $ × 20x / 100');
  assert.equal(lot.roiAvci.adim, 0);
  assert.equal(lot.roiAvci.kademeler.length, 3);
  assert.ok(lot.stopPx > 101.2, 'stop iğnenin ötesinde: ' + lot.stopPx);
  assert.equal(f.stops[0].quantity, 8);
});

test('R315 emir yolu: K1 %25 MARKET reduceOnly + stop +%4 ROI; K2 %45 + stop K1; iz süren; K3 kalanı kapatır', async () => {
  const f = fixture();
  const sp = createSpartacus(f.opts);
  await sp.openLot({ cand: { ...f.plan }, book: { bid: 100, ask: 100.01 }, signalClosedAt: f.plan.closedAt, entryStyle: 'MARKET_NOW', leverageWant: 20, commanderPermit: f.permit });
  const lot = [...sp._test.lots.values()][0];
  const ep = lot.entryPrice, K = lot.roiAvci.kademeler;
  const fiyat = m => { const px = Math.round(ep * (1 - m) * 100) / 100; f.cur.bid = px - 0.01; f.cur.ask = px; sp.onPrice('SOLUSDT', f.cur.bid, f.cur.ask); };
  fiyat(K[0].m + 0.001);
  const a = await sp._test.roiYonet(lot);
  assert.equal(a.adim, 1, JSON.stringify(a));
  let rp = reducePosts(f);
  assert.equal(rp.length, 1);
  assert.equal(rp[0].params.quantity, '2');
  assert.equal(rp[0].params.side, 'BUY');
  assert.equal(rp[0].params.type, 'MARKET');
  assert.match(rp[0].params.newClientOrderId, /^SPR1sp/);
  assert.ok(rp[0].params.newClientOrderId.length <= 36);
  assert.equal(lot.qty, 6);
  assert.equal(lot.roiAvci.adim, 1);
  assert.ok(lot.stopPx < ep, 'stop kâra geçti: ' + lot.stopPx);
  assert.equal(f.stops.at(-1).quantity, 6, 'stop kalan miktarla yeniden kondu');
  assert.equal(await sp._test.roiYonet(lot), null, 'aynı kademe tekrar emir göndermez');
  f.advance(5000);
  fiyat(K[1].m + 0.001);
  const b = await sp._test.roiYonet(lot);
  assert.equal(b.adim, 2);
  rp = reducePosts(f);
  assert.equal(rp.length, 2);
  assert.equal(rp[1].params.quantity, '3.6');
  assert.match(rp[1].params.newClientOrderId, /^SPR2sp/);
  assert.ok(Math.abs(lot.qty - 2.4) < 1e-9);
  assert.ok(lot.stopPx <= ep * (1 - K[0].m) + 0.011, 'stop K1 fiyatında: ' + lot.stopPx);
  const stopK2 = lot.stopPx;
  f.advance(60000);
  fiyat((K[1].m + K[2].m) / 2);
  await sp._test.roiYonet(lot);
  assert.ok(lot.stopPx < stopK2, 'iz süren stop sıkılaştı: ' + lot.stopPx + ' < ' + stopK2);
  f.advance(5000);
  fiyat(K[2].m + 0.002);
  const c = await sp._test.roiYonet(lot);
  assert.equal(c.tip, 'KAPAT');
  rp = reducePosts(f);
  assert.ok(rp.some(x => /^SPX/.test(x.params.newClientOrderId) && x.params.quantity === '2.4'), 'K3 kalanı kapattı');
  const st = sp._test.roiAvciStatus();
  assert.equal(st.acik, true);
  assert.equal(st.kademe, 2);
});

test('R315 tek parçalık lot: K1 emir göndermez, yalnız stopu kilitler; K2 tamamını kapatır', async () => {
  const f = fixture();
  const sp = createSpartacus(f.opts);
  await sp.openLot({ cand: { ...f.plan }, book: { bid: 100, ask: 100.01 }, signalClosedAt: f.plan.closedAt, entryStyle: 'MARKET_NOW', leverageWant: 20, commanderPermit: f.permit });
  const lot = [...sp._test.lots.values()][0];
  lot.origQty = 0.001; lot.qty = 0.001;
  const ep = lot.entryPrice, K = lot.roiAvci.kademeler;
  f.cur.ask = Math.round(ep * (1 - K[0].m - 0.002) * 100) / 100; f.cur.bid = f.cur.ask - 0.01; sp.onPrice('SOLUSDT', f.cur.bid, f.cur.ask);
  const a = await sp._test.roiYonet(lot);
  assert.equal(a.kapanan, 0);
  assert.equal(reducePosts(f).length, 0);
  assert.equal(lot.roiAvci.adim, 1);
  f.advance(5000);
  f.cur.ask = Math.round(ep * (1 - K[1].m - 0.002) * 100) / 100; f.cur.bid = f.cur.ask - 0.01; sp.onPrice('SOLUSDT', f.cur.bid, f.cur.ask);
  const b = await sp._test.roiYonet(lot);
  assert.equal(b.tamKapandi, true);
  assert.ok(reducePosts(f).some(x => /^SPX/.test(x.params.newClientOrderId)));
});

// --- Bağlantılar (kaynak) ---
test('R315 bağlantılar: ayar anahtarı, Office düğmesi, sunucu izin listesi, kurulum listeleri, erken iptal ve otomatik R yönetimi ROI lotunda yok', () => {
  const sp = src('spartacus.js');
  assert.match(sp, /const roiAvciLib = require\('\.\/roi-avci'\)/);
  assert.match(sp, /roiAvci: c\.roiAvci !== false/);
  assert.match(sp, /l\.partialDone === true \|\| l\.roiAvci\) return false; \/\/ R2544\.315/);
  assert.equal((sp.match(/if \(l\.roiAvci\) \{ await roiYonet\(l\)/g) || []).length, 2, 'iki yönetim döngüsü de merdivene geçer');
  for (const k of ['KURUMSAL_AKIS', 'GIRIS_KALKANI', 'MIKRO_TUZAK', 'TERS_TREND']) assert.ok(sp.includes(`roiKalkanAtla(cand, '${k}'`), k);
  assert.ok(sp.includes("originalTrigger.agent === 'ROI_AVCI' ? roiAvciLib.tetikTaze("));
  assert.ok(sp.includes("if (arenaSignal?.agent === 'ROI_AVCI') return buildRoiAvciPlan("));
  assert.ok(src('server.js').includes("'kovalamaFreni','roiAvci','top6Model'"));
  assert.ok(src('office-dashboard/office-server.js').includes("'kovalamaFreni', 'roiAvci', 'top6Model'"));
  const off = src('office-dashboard/public/office.html');
  assert.ok(off.includes('id="spBtnRoi"'));
  assert.ok(off.includes("wire('spBtnRoi',()=>spSave({roiAvci:cfg.roiAvci===false}))"));
  assert.ok(src('manage.ps1').includes("'roi-avci.js'"));
  assert.ok(src('jev-brain/JEV-DEPLOY.ps1').includes("'roi-avci.js'"));
  assert.match(sp, /const SPARTACUS_VERSION = 'R2544\.348-SPARTACUS'/);
  assert.match(src('server.js'), /const RUNTIME_RELEASE='R2544\.348';/);
  assert.match(src('office-dashboard/office-server.js'), /2\.5\.298-R2544\.348-JEV-Brain/);
});

test('R315 ROI kalkan atlama kaydı adaya yazılır; ROI olmayan adayda kalkan aynen çalışır', () => {
  const sp = src('spartacus.js');
  const i = sp.indexOf('function roiKalkanAtla(');
  const body = sp.slice(i, sp.indexOf('\n  }\n', i) + 4);
  const fn = new Function('telemetry', body + '\nreturn roiKalkanAtla;')({});
  const roi = { top3Agent: 'ROI_AVCI', roiAvci: {} };
  assert.equal(fn(roi, 'TERS_TREND', { '5m': 'UP' }), true);
  assert.deepEqual(roi.roiAvci.kalkan, [{ ad: 'TERS_TREND', detay: { '5m': 'UP' } }]);
  assert.equal(fn({ top3Agent: 'TOP3_LIQ_SWEEP_REVERSAL' }, 'TERS_TREND'), false);
  assert.equal(fn(null, 'TERS_TREND'), false);
});

// --- Uçtan uca: Top 6 #4 coin → ROI durum makinesi → JEV → emir ---
test('R315 arena: Top 6 #4 coinde süpürme + geri yutma JEV\'e ROI_AVCI planıyla gider, JEV SHORT der, lot ROI merdiveniyle açılır', async () => {
  const { createJevClient } = require('../jev-decision');
  const { marketPacket } = require('../jev-market-packet');
  const engine = require('../engine');
  const { k: k1, T } = mumlar(1);
  let now = T;
  const duz = (ms, n, base) => Array.from({ length: n }, (_, i) => { const ot = Math.floor(now / ms) * ms - (n - i) * ms;
    return { openTime: ot, closeTime: ot + ms - 1, open: base, high: base + 0.5, low: base - 0.5, close: base, volume: 2000, quoteVolume: 200000, takerBuyQuote: 100000 }; });
  const frames = () => { const tfs = ['1m', '3m', '5m', '15m', '30m', '1h', '4h'];
    return { '1m': k1, '3m': duz(180000, 64, 108), '5m': duz(300000, 64, 108), '15m': duz(900000, 64, 107), '30m': duz(1800000, 64, 106),
      '1h': duz(3600000, 64, 104), '4h': duz(14400000, 64, 100), requireShortFrames: true,
      observations: Object.fromEntries(tfs.map(tf => [tf, { requestAt: now - 60, observedAt: now - 40, forming: null }])) }; };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r315-arena-'));
  writeConfig(dir, { geriCekilmeR: 0, commanderScan: true, test: false, live: true, committeeEnabled: false, marginQuote: 40, leverage: 10, maxPositions: 2,
    entryMode: 'MARKET', makerGiris: false, kovalamaFreni: false, longEnabled: true, shortEnabled: true });
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'jev.json'), '{"enabled":true}');
  let jevCalls = 0, paket = null;
  const client = createJevClient({ root: dir, clock: () => now, apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_u, init) => { jevCalls++; paket = JSON.parse(init.body);
      return new Response(JSON.stringify({ answers: { decision: { choice: 'SHORT', confidence: 0.7 }, p_1r_long: { noul: 0.3 }, p_1r_short: { noul: 0.7 }, reason: { choice: 'FLOW' } } })); } });
  let mid = 109.5, br = 0.7, likit = 50000;
  const q = () => ({ bid: mid - 0.01, ask: mid + 0.01, bq: 500, aq: 500, receivedAt: now, exchangeAt: now - 100 });
  const levs = [], emirler = [];
  const sp = createSpartacus({
    root: dir, dataDir: path.join(dir, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    fetchUniverse: async () => [
      { symbol: 'AAAUSDT', tier: 'TOP6', rank: 1, priceChangePercent: '40', quoteVolume: '90000000' },
      { symbol: 'ROIXUSDT', tier: 'TOP6', rank: 4, priceChangePercent: '25', highPrice: '110', lowPrice: '80', quoteVolume: '60000000' }],
    fetchFrames: async () => frames(), fetchBook: async () => q(),
    streamSnapshotOf: sym => sym === 'ROIXUSDT' ? { available: true, symbol: sym, ageMs: 100, ...q(), asOf: now - 100, bookAsOf: now - 150, cvdAgeMs: 300,
      orderFlow: { windows: { '30s': { buyRatio: br, trades: 50, coverageMs: 29000 }, '60s': { buyRatio: br, trades: 80 } }, tradeClock: { fast: { buyRatio: br, priceMoveBps: -5 }, noiseBps20: 5, intensityRatio: 1.5 } },
      observedLiquidations: { windowMs: 900000, shortLiquidatedQuote: 60000, longLiquidatedQuote: 0, velocity: { '60s': { shortQuote: likit, longQuote: 0 } }, cascade: { available: false } } } : null,
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: -0.2 }, funding: { ratePct: 0.01 } }),
    microstructureOf: async () => ({ available: true, l2DepthUsd: 60000, depth20Imbalance: -0.1 }),
    liquidationsOf: async () => ({ ws15m: { count: 4, longQuote: 0, shortQuote: 60000 } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: Object.fromEntries(['1m', '3m', '5m', '15m', '30m', '1h', '4h'].map(tf => [tf, engine.structure(frames()[tf], tf)])),
      timingFrames: { '1m': engine.structure(k1, '1m') }, livePrice: mid, microstructure: { available: true, ...q() } }),
    jevCommander: client.sovereignSpartacusCommander,
    transport: {
      async _fetchJson(m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: params.symbol || 'ROIXUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 25 }] }];
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') { levs.push(Number(params.leverage)); return { symbol: params.symbol, leverage: Number(params.leverage) }; }
        if (ep === '/fapi/v1/order' && m === 'POST') { emirler.push(params); return { symbol: params.symbol, clientOrderId: params.newClientOrderId, orderId: 5, status: 'FILLED', executedQty: params.quantity, avgPrice: String(mid - 0.01) }; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 801 }; }
    }
  });
  await sp.top3ArenaTick();
  const d1 = sp._test.roiAvciStatus().top6.find(x => x.sym === 'ROIXUSDT');
  assert.equal(d1.durum, 'GERI_YUTMA_BEKLENIYOR', JSON.stringify(sp._test.roiAvciStatus().top6));
  now = T + 40000; mid = 108; br = 0.40; likit = 0;
  const r = await sp.top3ArenaTick();
  const st = sp._test.roiAvciStatus();
  const lot = [...sp._test.lots.values()].find(l => l.sym === 'ROIXUSDT');
  assert.ok(st.tetik >= 1, 'tetik sayıldı');
  assert.equal(jevCalls, 1, 'JEV bir kez soruldu; skip: ' + JSON.stringify(sp.status().universe?.find?.(u => u.sym === 'ROIXUSDT')));
  assert.ok(JSON.stringify(paket).includes('ROI AVCI'), 'JEV plan gerekçesinde ROI merdivenini görür');
  assert.equal(r.dispatched, 'ROIXUSDT');
  assert.ok(lot, 'lot açıldı');
  assert.equal(lot.top3Agent, 'ROI_AVCI');
  assert.equal(lot.side, 'SHORT');
  assert.equal(lot.marginQuote, 40);
  assert.ok(lot.leverage >= 10 && lot.leverage <= 20, 'kaldıraç ' + lot.leverage);
  assert.ok(lot.stopPx > 110, 'stop iğnenin (110) ötesinde: ' + lot.stopPx);
  assert.equal(lot.roiAvci.kademeler.length, 3);
  assert.ok(emirler.some(e => e.side === 'SELL' && !e.reduceOnly), 'SHORT giriş emri');
});

test('R315 tasfiye kanıtı market.js liquidationVelocity çıktısının GERÇEK şeklini okur (velocity = pencereler)', () => {
  const ms = fs.readFileSync(path.join(root, 'market.js'), 'utf8');
  assert.match(ms, /velocity:liqVelocity\.windows,\s*\n\s*cascade:liqVelocity\.cascade/);
  const k = mumlar(1).k;
  const gercek = { observedLiquidations: { windowMs: 900000, coverageMs: 900000, shortLiquidatedQuote: 60000, longLiquidatedQuote: 0,
    velocity: { '10s': { shortQuote: 0 }, '60s': { windowMs: 60000, count: 9, longQuote: 0, shortQuote: 50000 }, '300s': { shortQuote: 50000 } }, cascade: { available: false } } };
  assert.equal(R.supurmeKaniti('SHORT', gercek, k).likit, true);
  assert.equal(R.supurmeKaniti('LONG', gercek, k).likit, false, 'yön: yukarı süpürmede short tasfiyesi sayılır');
  const kaskat = { observedLiquidations: { windowMs: 900000, velocity: {}, cascade: { available: true, type: 'LONG_LIQUIDATION_CASCADE' } } };
  assert.equal(R.supurmeKaniti('LONG', kaskat, k).likit, true);
  const yeni = { observedLiquidations: { windowMs: 900000, coverageMs: 60000, shortLiquidatedQuote: 5000, velocity: { '60s': { shortQuote: 5000 } }, cascade: { available: false } } };
  assert.equal(R.supurmeKaniti('SHORT', yeni, k).likit, false, 'yeni abonelikte taban kapsama süresiyle: 5000/dk tabanın 2,2 katı değil');
});

test('R315 kademe emri cevabı kaybolursa kimlikle sorgulanır; borsada dolmuşsa merdiven ilerler (tekrar emir yok)', async () => {
  const f = fixture();
  const asil = f.opts.transport._fetchJson;
  let kayip = true;
  f.opts.transport._fetchJson = async (m, ep, o = {}) => {
    const p = o.params || {};
    if (ep === '/fapi/v1/order' && m === 'POST' && /^SPR1/.test(p.newClientOrderId || '') && kayip) {
      kayip = false; await asil(m, ep, o); throw Object.assign(new Error('zaman aşımı'), { requestSent: true });
    }
    if (ep === '/fapi/v1/order' && m === 'GET' && /^SPR1/.test(p.origClientOrderId || '')) return { symbol: 'SOLUSDT', clientOrderId: p.origClientOrderId, orderId: 77, status: 'FILLED', executedQty: '2', avgPrice: '98.1' };
    return asil(m, ep, o);
  };
  const sp = createSpartacus(f.opts);
  await sp.openLot({ cand: { ...f.plan }, book: { bid: 100, ask: 100.01 }, signalClosedAt: f.plan.closedAt, entryStyle: 'MARKET_NOW', leverageWant: 20, commanderPermit: f.permit });
  const lot = [...sp._test.lots.values()][0];
  const K = lot.roiAvci.kademeler;
  f.cur.ask = Math.round(lot.entryPrice * (1 - K[0].m - 0.001) * 100) / 100; f.cur.bid = f.cur.ask - 0.01; sp.onPrice('SOLUSDT', f.cur.bid, f.cur.ask);
  const a = await sp._test.roiYonet(lot);
  assert.equal(a.adim, 1, JSON.stringify(a));
  assert.equal(lot.roiAvci.adim, 1);
  assert.equal(lot.qty, 6);
  assert.equal(lot.roiAvci.log[0].emir.kurtarildi, true);
  assert.equal(reducePosts(f).length, 1, 'ikinci emir gönderilmedi');
});

test('R316 aday: kademe emri kısmi dolarsa lot miktarı DOLAN miktara göre düşer; hiç dolmazsa merdiven ilerlemez, yeni kimlikle yeniden denenir', async () => {
  for (const durum of ['KISMI', 'SIFIR']) {
    const f = fixture();
    const asil = f.opts.transport._fetchJson;
    let ilk = true;
    f.opts.transport._fetchJson = async (m, ep, o = {}) => {
      const p = o.params || {};
      if (ep === '/fapi/v1/order' && m === 'POST' && /^SPR1/.test(p.newClientOrderId || '') && ilk) {
        ilk = false;
        if (durum === 'KISMI') { await asil(m, ep, { ...o, params: { ...p, quantity: '1' } }); return { status: 'EXPIRED', executedQty: '1', avgPrice: '98', orderId: 5, clientOrderId: p.newClientOrderId }; }
        return { status: 'EXPIRED', executedQty: '0', avgPrice: '0', orderId: 6, clientOrderId: p.newClientOrderId };
      }
      return asil(m, ep, o);
    };
    const sp = createSpartacus(f.opts);
    await sp.openLot({ cand: { ...f.plan }, book: { bid: 100, ask: 100.01 }, signalClosedAt: f.plan.closedAt, entryStyle: 'MARKET_NOW', leverageWant: 20, commanderPermit: f.permit });
    const lot = [...sp._test.lots.values()][0];
    const K = lot.roiAvci.kademeler;
    f.cur.ask = Math.round(lot.entryPrice * (1 - K[0].m - 0.001) * 100) / 100; f.cur.bid = f.cur.ask - 0.01; sp.onPrice('SOLUSDT', f.cur.bid, f.cur.ask);
    const a = await sp._test.roiYonet(lot);
    if (durum === 'KISMI') {
      assert.equal(a.adim, 1, JSON.stringify(a));
      assert.equal(lot.qty, 7, 'kalan = 8 − dolan 1 (plan 2 değil)');
      assert.equal(lot.roiAvci.log[0].qty, 1);
      assert.equal(lot.roiAvci.log[0].planQty, 2);
    } else {
      assert.equal(a.ok, false); assert.equal(a.reason, 'ROI_KADEME_DOLMADI');
      assert.equal(lot.roiAvci.adim, 0); assert.equal(lot.qty, 8);
      f.advance(3100); sp.onPrice('SOLUSDT', f.cur.bid, f.cur.ask);
      const b = await sp._test.roiYonet(lot);
      assert.equal(b.adim, 1, JSON.stringify(b));
      const ids = reducePosts(f).map(x => x.params.newClientOrderId);
      assert.ok(ids.some(x => /^SPR1r1sp/.test(x)), JSON.stringify(ids));
      assert.equal(lot.qty, 6);
    }
  }
});
