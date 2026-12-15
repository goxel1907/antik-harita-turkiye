'use strict';
// R2544.316 — Defter Bölme (publicShardSize:7), BBO (@bookTicker) Kurtarma, İki Fazlı Tetik Mührü, Açık 1m Mum + ATR Tamponu ve Kısmi Kademe/Stop Kilidi Doğrulaması.
// Sahte borsa ve sahte WebSocket: gerçek ağ yok, uydurma anahtarlar.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const R = require('../roi-avci');
const { StreamingMarket } = require('../market');
const { LocalL2Manager } = require('../local-l2');
const { createSpartacus, writeConfig, buildRoiAvciPlan, expectedFrameClose } = require('../spartacus');

class FakeWs {
  constructor(url) {
    this.url = url;
    this.readyState = 1;
    this.sent = [];
    this.listeners = {};
    FakeWs.instances.push(this);
    setImmediate(() => this.emit('open', {}));
  }
  addEventListener(name, fn) { (this.listeners[name] || (this.listeners[name] = [])).push(fn); }
  emit(name, ev) { for (const fn of this.listeners[name] || []) fn(ev); }
  send(payload) { this.sent.push(JSON.parse(payload)); }
  close() { this.readyState = 3; }
}
FakeWs.instances = [];

function mumlar(d = 1, hacimSon = 1000) {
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

test('R316 market: publicShardSize=7 bookTicker ve depth20 akışlarını 7\'li ayrı soketlere böler; taze kaynak eskiyi ezmez', async () => {
  FakeWs.instances = [];
  let now = 1_700_000_000_000;
  const sm = new StreamingMarket({ WebSocketImpl: FakeWs, now: () => now, maxSymbols: 16, publicShardSize: 7 });
  const syms = Array.from({ length: 16 }, (_, i) => `COIN${i + 1}USDT`);
  sm.ensureSymbols(syms);
  await new Promise(r => setImmediate(r));
  const h0 = sm.health();
  assert.equal(h0.publicShardSize, 7);
  const bookChans = Object.values(h0.channels).filter(c => c.kind === 'book');
  const depthChans = Object.values(h0.channels).filter(c => c.kind === 'depth');
  assert.equal(bookChans.length, 3, '16 sembol 7+7+2 olarak 3 book soketine bölünür');
  assert.equal(depthChans.length, 3, '16 sembol 7+7+2 olarak 3 depth20 soketine bölünür');
  assert.ok(bookChans.every(c => c.symbols <= 7 && c.streams.length === 1 && c.streams[0] === 'bookTicker'));
  assert.ok(depthChans.every(c => c.symbols <= 7 && c.streams.length === 1 && c.streams[0] === 'depth20@100ms'));

  // bookTicker t=now-2000 gelsin, ardından daha taze 20 kademeli depth20 t=now-100 gelsin → defter tepesi DEPTH20 olmalı; gecikmiş eski bookTicker ezemez
  sm.ingest({ e: 'bookTicker', s: 'COIN1USDT', b: '10.00', a: '10.02', B: '50', A: '60', E: now - 2000, u: 100 });
  assert.equal(sm.snapshot('COIN1USDT', now).bookSource, 'BOOKTICKER');
  const b20 = Array.from({ length: 20 }, (_, i) => [(10.05 - i * 0.01).toFixed(2), '80']);
  const a20 = Array.from({ length: 20 }, (_, i) => [(10.06 + i * 0.01).toFixed(2), '90']);
  sm.ingest({ e: 'depthUpdate', s: 'COIN1USDT', E: now - 100, u: 105, b: b20, a: a20 });
  const s1 = sm.snapshot('COIN1USDT', now);
  assert.equal(s1.bookSource, 'DEPTH20');
  assert.equal(s1.bid, 10.05);
  assert.equal(s1.ask, 10.06);
  // Gecikmiş eski bookTicker (E = now - 500 < now - 100) taze DEPTH20 fiyatını EZEMEZ!
  sm.ingest({ e: 'bookTicker', s: 'COIN1USDT', b: '9.90', a: '9.95', B: '10', A: '10', E: now - 500, u: 102 });
  assert.equal(sm.snapshot('COIN1USDT', now).bid, 10.05, 'eski olay saatli bookTicker taze fiyatı ezmedi');
  assert.equal(sm.health().lastBookTickerAt, now);
  assert.equal(sm.health().lastDepthMsgAt, now);
  sm.shutdown();
});

test('R316 localL2: pu sıra boşluğu (puGapCount), snapshotResyncCount ve resyncWaitMs sağlıkta izlenir', async () => {
  FakeWs.instances = [];
  let now = 1_700_000_010_000, lastId = 100;
  const l2 = new LocalL2Manager({
    WebSocketImpl: FakeWs,
    now: () => now,
    minReseedMs: 10,
    snapshotLoader: async () => ({ lastUpdateId: lastId, bids: [['100.0', '10']], asks: [['100.1', '10']] })
  });
  l2.ensureSymbol('SOLUSDT', { priority: 'BURST' });
  await new Promise(r => setImmediate(r));
  await l2._seed('SOLUSDT');
  l2.ingest({ e: 'depthUpdate', s: 'SOLUSDT', E: now, U: 99, u: 101, pu: 98, b: [['100.0', '12']], a: [['100.1', '11']] });
  assert.equal(l2.snapshot('SOLUSDT', now).state, 'HEALTHY');

  // pu boşluğu enjekte et (pu=101 yerine pu=999)
  now += 50; lastId = 200;
  l2.ingest({ e: 'depthUpdate', s: 'SOLUSDT', E: now, U: 150, u: 155, pu: 999, b: [['100.0', '9']], a: [['100.1', '9']] });
  assert.equal(l2.health().puGapCount, 1);
  assert.equal(l2.health().snapshotResyncCount, 1);
  await new Promise(r => setImmediate(r));
  now += 80;
  l2.ingest({ e: 'depthUpdate', s: 'SOLUSDT', E: now, U: 199, u: 202, pu: 198, b: [['100.0', '15']], a: [['100.1', '14']] });
  const h = l2.health();
  assert.equal(l2.snapshot('SOLUSDT', now).state, 'HEALTHY');
  assert.equal(h.resyncWaitMs, 80, 'pu boşluğundan sağlıklı köprüye kadar geçen süre = 80 ms');
  assert.equal(h.lastDepthMsgAt, now);
  l2.shutdown();
});

test('R316 ROI açık 1m mum + ATR1m tamponu + ageMs:null koruması + K2→K3 süreklilik ve uygulanabilir curPct', () => {
  // 1) ageMs: null bayat/belirsiz sayılır
  assert.equal(R.akisOrani({ ageMs: null, orderFlow: { windows: { '60s': { trades: 50, buyRatio: 0.35 } } } }, 1000), null);
  assert.equal(R.akisOrani({ ageMs: 200, orderFlow: { windows: { '60s': { trades: 50, buyRatio: 0.35 } } } }, 1000), 0.35);

  // 2) Kapalı mumlar H15=108.5'i aşmamışken, AÇIK 1m mum (closeTime >= now) 110.6 iğnesi + 5000 hacim yaptı ve fiyat 108.0'a geri yutuldu
  const { k, T } = mumlar(1, 1000);
  k[79] = { ...k[79], high: 108.4, close: 108.2, quoteVolume: 1000 }; // son kapalı mum H15'i (108.5) süpürmedi!
  const acikMum = { openTime: k[79].closeTime + 1, closeTime: k[79].closeTime + 60000, open: 108.2, high: 110.6, low: 107.9, close: 108.0, volume: 60, quoteVolume: 5200 };
  const st = {};
  const sig = R.tetikDegerlendir(st, {
    sym: 'FRAXUSDT', now: T, mid: 108.0, k1: [...k, acikMum],
    snap: { ageMs: 120, orderFlow: { windows: { '60s': { trades: 45, buyRatio: 0.38 }, '5s': { buyRatio: 0.35 } } }, localL2: { absorption: { side: 'ASK', confidence: 0.72 } } }
  });
  assert.equal(sig.triggered, true, 'açık 1m mum iğnesi ve hacim doruğu dakika kapanmadan yakalandı');
  assert.equal(sig.roi.ignePx, 110.6);
  assert.equal(sig.roi.kanit.hacim, true);
  assert.equal(sig.roi.reaksiyon.etiket, 'EMILIM_LEHTE');

  // 3) ATR1m yüksekken tampon 0.0045'in üstüne çıkar (<=0.016 tavan) ve golge alanı üretilir
  const pDar = R.planHesapla({ side: 'SHORT', px: 100, ignePx: 101.0, a60: 0.09, sigma5: 0.002, atr1: 0.002, cift: true });
  const pGenis = R.planHesapla({ side: 'SHORT', px: 100, ignePx: 101.0, a60: 0.09, sigma5: 0.002, atr1: 0.015, cift: true });
  assert.equal(pDar.ok && pGenis.ok, true);
  assert.ok(pGenis.ds > pDar.ds, `ATR1m tamponu ds'yi genişletti: ${pGenis.ds} > ${pDar.ds}`);
  assert.ok(pGenis.golge && typeof pGenis.golge.pGereken === 'number' && typeof pGenis.golge.deltaPStarSaf === 'number');

  // 4) yonetimKarari: bestPct K1'i görmüş ama curPct geri çekilmişse MARKET kademe ateşlemez; K2→K3 iz süren stop k1.m'den süreklilikle başlar
  const lot = { side: 'SHORT', entryPrice: 100, leverage: pDar.L, openedAt: 0, bestPct: pDar.kademeler[0].m + 0.003, curPct: pDar.kademeler[0].m * 0.5, roiAvci: { adim: 0, kademeler: pDar.kademeler } };
  assert.equal(R.yonetimKarari(lot, 1000), null, 'fiyat K1 altına çekilmişken MARKET kademe satışı yapılmaz');
  lot.roiAvci.adim = 2;
  lot.bestPct = pDar.kademeler[1].m + 0.0001;
  lot.curPct = pDar.kademeler[1].m;
  const iz = R.yonetimKarari(lot, 1000);
  assert.equal(iz.tip, 'IZ');
  assert.ok(Math.abs(iz.stopPct - pDar.kademeler[0].m) < 0.0002, 'K2→K3 iz süren stop k1.m noktasından sıçramasız başlar');
});

test('R316 uçtan uca: (A) hem WS hem BBO bayatsa tetik düşer ama ATESLENDI kilitlenmez, 2.5 sn sonra taze BBO ile JEV\'e ulaşır ve mühürlenir', async () => {
  const { createJevClient } = require('../jev-decision');
  const { marketPacket } = require('../jev-market-packet');
  const engine = require('../engine');
  const { k: k1, T } = mumlar(1);
  let now = T;
  const duz = (ms, n, base) => Array.from({ length: n }, (_, i) => {
    const ot = Math.floor(now / ms) * ms - (n - i) * ms;
    return { openTime: ot, closeTime: ot + ms - 1, open: base, high: base + 0.5, low: base - 0.5, close: base, volume: 2000, quoteVolume: 200000, takerBuyQuote: 100000 };
  });
  const frames = () => {
    const tfs = ['1m', '3m', '5m', '15m', '30m', '1h', '4h'];
    return {
      '1m': k1, '3m': duz(180000, 64, 108), '5m': duz(300000, 64, 108), '15m': duz(900000, 64, 107),
      '30m': duz(1800000, 64, 106), '1h': duz(3600000, 64, 104), '4h': duz(14400000, 64, 100), requireShortFrames: true,
      observations: Object.fromEntries(tfs.map(tf => [tf, { requestAt: now - 60, observedAt: now - 40, forming: null }]))
    };
  };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r316-bbo-'));
  writeConfig(dir, { geriCekilmeR: 0, commanderScan: true, test: false, live: true, committeeEnabled: false, marginQuote: 40, leverage: 10, maxPositions: 2,
    entryMode: 'MARKET', makerGiris: false, kovalamaFreni: false, longEnabled: true, shortEnabled: true });
  fs.mkdirSync(path.join(dir, 'config'), { recursive: true });
  fs.writeFileSync(path.join(dir, 'config', 'jev.json'), '{"enabled":true}');
  let jevCalls = 0;
  const client = createJevClient({
    root: dir, clock: () => now, apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async () => {
      jevCalls++;
      return new Response(JSON.stringify({ answers: { decision: { choice: 'SHORT', confidence: 0.72 }, p_1r_long: { noul: 0.28 }, p_1r_short: { noul: 0.72 }, reason: { choice: 'FLOW' } } }));
    }
  });
  let mid = 109.5, br = 0.7, likit = 50000;
  let wsBookAge = 150, restBookAge = 80;
  const restQuote = () => ({ bid: mid - 0.01, ask: mid + 0.01, bq: 500, aq: 500, receivedAt: now - restBookAge, exchangeAt: now - restBookAge, rttMs: 45 });
  const sp = createSpartacus({
    root: dir, dataDir: path.join(dir, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    fetchUniverse: async () => [
      { symbol: 'AAAUSDT', tier: 'TOP6', rank: 1, priceChangePercent: '40', quoteVolume: '90000000' },
      { symbol: 'FRAXUSDT', tier: 'TOP6', rank: 2, priceChangePercent: '22', highPrice: '110', lowPrice: '80', quoteVolume: '60000000' }
    ],
    fetchFrames: async () => frames(),
    fetchBook: async () => restQuote(),
    streamSnapshotOf: sym => sym === 'FRAXUSDT' ? {
      available: true, symbol: sym, ageMs: 100, bid: mid - 0.01, ask: mid + 0.01,
      asOf: now - 100, bookAsOf: now - wsBookAge, cvdAgeMs: 250, eventLagMs: 0,
      orderFlow: { windows: { '30s': { buyRatio: br, trades: 50, coverageMs: 29000 }, '60s': { buyRatio: br, trades: 80 } }, tradeClock: { fast: { buyRatio: br, priceMoveBps: -5 }, noiseBps20: 5, intensityRatio: 1.5 } },
      observedLiquidations: { windowMs: 900000, shortLiquidatedQuote: 60000, longLiquidatedQuote: 0, velocity: { '60s': { shortQuote: likit, longQuote: 0 } }, cascade: { available: false } }
    } : null,
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: -0.2 }, funding: { ratePct: 0.01 } }),
    microstructureOf: async () => ({ available: true, l2DepthUsd: 60000, depth20Imbalance: -0.1 }),
    liquidationsOf: async () => ({ ws15m: { count: 4, longQuote: 0, shortQuote: 60000 } }),
    commanderMarket: async sym => marketPacket({
      symbol: sym,
      frames: Object.fromEntries(['1m', '3m', '5m', '15m', '30m', '1h', '4h'].map(tf => [tf, engine.structure(frames()[tf], tf)])),
      timingFrames: { '1m': engine.structure(k1, '1m') }, livePrice: mid, microstructure: { available: true, ...restQuote() }
    }),
    jevCommander: client.sovereignSpartacusCommander,
    transport: {
      async _fetchJson(m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: params.symbol || 'FRAXUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 12 }] }];
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') return { symbol: params.symbol, leverage: Math.min(12, Number(params.leverage)) };
        if (ep === '/fapi/v1/order' && m === 'POST') return { symbol: params.symbol, clientOrderId: params.newClientOrderId, orderId: 9, status: 'FILLED', executedQty: params.quantity, avgPrice: '107.50' };
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 901 }; }
    }
  });

  // Adım 1: süpürme başlar
  await sp.top3ArenaTick();
  // Adım 2: geri yutma tamam ama WS defteri 3.9 sn bayat VE REST BBO 2.4 sn bayat (>1 sn) → JEV'e gitmez ama ATESLENDI kilitlenmez!
  now = T + 35000; mid = 108; br = 0.39; likit = 0; wsBookAge = 3900; restBookAge = 2400;
  await sp.top3ArenaTick();
  assert.equal(jevCalls, 0, 'hem WS hem BBO bayatken JEV çağrılmaz');
  const stBayat = sp._test.roiAvciState.get('FRAXUSDT');
  assert.equal(stBayat.supurme.atildi, false, 'bayat defter düşüşü ATESLENDI mührü vurmadı!');
  assert.equal(sp._test.roiAvciStatus().huni.veriReddi, 1);

  // Adım 3: 2.5 sn sonra WS defteri hâlâ 3.9 sn bayat ama BBO taze (80 ms <= 1000 ms) → BBO kurtarır, JEV çağrılır, lot 12x ve 107.50 dolumla yeniden ölçeklenerek açılır!
  now = T + 37500; wsBookAge = 3900; restBookAge = 80;
  await sp.top3ArenaTick();
  assert.equal(jevCalls, 1, '2.5 sn sonra taze BBO ile sinyal kurtarılıp JEV\'e ulaştı');
  const stAcik = sp._test.roiAvciStatus();
  assert.equal(stAcik.bboKurtarilan, 1);
  assert.equal(stAcik.huni.bboKurtarilan, 1);
  assert.equal(stAcik.huni.jevGiden, 1);
  assert.equal(stAcik.huni.acilanLot, 1);
  assert.equal(stBayat.supurme.atildi, true, 'lot açılınca mühürlendi');
  const lot = [...sp._test.lots.values()].find(l => l.sym === 'FRAXUSDT');
  assert.ok(lot, 'FRAXUSDT lotu açıldı');
  assert.equal(lot.leverage, 12, 'borsa bracket 12x sınırı uygulandı');
  assert.equal(lot.roiAvci.L, 12, 'roiAvci.L gerçekleşen 12x kaldıraca güncellendi');
  const beklenenM1 = Math.round((lot.roiAvci.kademeler[0].roi / 12 + R.ROI_AVCI.ucret) * 1e6) / 1e6;
  assert.equal(lot.roiAvci.kademeler[0].m, beklenenM1, 'kademe yüzdesi gerçekleşen 12x ve 107.50 doluma göre yeniden hesaplandı');

  // Adım 4: sonraki turda mükerrer JEV çağrısı olmaz
  now = T + 40000;
  await sp.top3ArenaTick();
  assert.equal(jevCalls, 1, 'mühürlü süpürme mükerrer JEV çağrısı üretmez');
});

test('R316 roiYonet: belirsiz executedQty=0 koruması, kısmi dolum tamamlama (1/2 + 1/2) ve kilitStopPct stop tekrarı', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r316-kademe-'));
  const at = Date.parse('2026-12-15T10:20:00+03:00');
  const policy = writeConfig(dir, { commanderScan: true, test: true, live: true, marginQuote: 40, leverage: 10, entryMode: 'MARKET', makerGiris: false, kovalamaFreni: false });
  const plan = buildRoiAvciPlan({
    sym: 'SOLUSDT', book: { bid: 100, ask: 100.01 }, cfg: { ...policy, longEnabled: true, shortEnabled: true },
    arenaSignal: { side: 'SHORT', trigger: 'AVCI_SUPURME_GERI_YUTMA', roi: { ignePx: 101.2, seviye: 100.6, a60: 0.09, sigma5: 0.004, cift: true } }, closedAt: expectedFrameClose('15m', at)
  })[0];
  const cur = { bid: 100, ask: 100.01 };
  let offset = 0, pos = 0, postMode = 'BELIRSIZ', stopFailOnce = false;
  const stops = [], reduceOrders = [];
  const sp = createSpartacus({
    root: dir, dataDir: path.join(dir, 'data'), clock: () => at + offset, autoTimers: false, armed: () => true,
    fetchBook: async () => ({ ...cur, bq: 100, aq: 100 }), streamSnapshotOf: () => ({ symbol: 'SOLUSDT', ...cur, ageMs: 0 }), testMode: () => false,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    transport: {
      async _fetchJson(method, endpoint, { params = {} } = {}) {
        if (endpoint === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'SOLUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (endpoint === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
        if (endpoint === '/fapi/v3/positionRisk') return pos ? [{ symbol: 'SOLUSDT', positionSide: 'BOTH', positionAmt: String(pos) }] : [];
        if (endpoint === '/fapi/v1/order' && method === 'POST') {
          const q = Number(params.quantity);
          if (params.reduceOnly === 'true') {
            reduceOrders.push({ ...params });
            if (postMode === 'BELIRSIZ') return { symbol: 'SOLUSDT', clientOrderId: params.newClientOrderId, orderId: 11, status: 'NEW' }; // executedQty eksik!
            if (postMode === 'KISMI_1') { pos += 1; return { symbol: 'SOLUSDT', clientOrderId: params.newClientOrderId, orderId: 12, status: 'EXPIRED', executedQty: '1', avgPrice: String(cur.ask) }; }
            pos += q;
            return { symbol: 'SOLUSDT', clientOrderId: params.newClientOrderId, orderId: 13, status: 'FILLED', executedQty: String(q), avgPrice: String(cur.ask) };
          }
          pos = -q;
          return { symbol: 'SOLUSDT', clientOrderId: params.newClientOrderId, orderId: 10, status: 'FILLED', executedQty: String(q), avgPrice: '100' };
        }
        if (endpoint === '/fapi/v1/order' && method === 'GET' && /^SPR1/.test(params.origClientOrderId || '')) return {}; // sorgu da belirsiz dönsün
        return {};
      },
      async cancelAlgoOrder() { return { ok: true }; },
      async placeRunnerStop(s) {
        if (stopFailOnce) { stopFailOnce = false; throw new Error('GECICI_STOP_HATASI'); }
        stops.push({ ...s });
        return { ok: true, algoId: 500 + stops.length };
      }
    }
  });
  const openRes = await sp.openLot({ cand: { ...plan }, book: { bid: 100, ask: 100.01 }, signalClosedAt: plan.closedAt, entryStyle: 'MARKET_NOW', leverageWant: 20, commanderPermit: { mode: 'LIVE', policy, top3Arena: true } });
  assert.equal(openRes.ok, true, JSON.stringify(openRes));
  const lot = [...sp._test.lots.values()][0];
  const K = lot.roiAvci.kademeler;
  cur.ask = Math.round(lot.entryPrice * (1 - K[0].m - 0.002) * 100) / 100; cur.bid = cur.ask - 0.01;
  sp.onPrice('SOLUSDT', cur.bid, cur.ask);

  // 1) executedQty tanımsız/NaN geldiğinde ASLA q (2) düşmez, 0 sayılır!
  const rBelirsiz = await sp._test.roiYonet(lot);
  assert.equal(rBelirsiz.ok, false);
  assert.equal(rBelirsiz.reason, 'ROI_KADEME_BELIRSIZ');
  assert.equal(lot.qty, 8, 'belirsiz yanıtta hayalet miktar düşümü yapılmadı');
  assert.equal(lot.roiAvci.adim, 0);

  // 2) K1 hedefi 2 iken yalnız 1 dolarsa: lot.qty=7 olur, stop miktarı 7'ye senkronlanır, ama r.adim 0'da kalır (kalan 1 unutulmaz!)
  offset += 3500; postMode = 'KISMI_1'; sp.onPrice('SOLUSDT', cur.bid, cur.ask);
  const rKismi = await sp._test.roiYonet(lot);
  assert.equal(rKismi.kismi, true);
  assert.equal(lot.qty, 7);
  assert.equal(lot.roiAvci.adim, 0, 'kademe tam dolmadan adim 1\'e atlamadı');
  assert.equal(lot.roiAvci.kademeDolum[1].remainingQty, 1);
  assert.equal(stops.at(-1).quantity, 7, 'borsa stopu yeni 7 miktarıyla senkronlandı');

  // 3) Kalan 1 dolarken stop taşıması ilk denemede hata versin → r.adim=1 ve kilitStopPct kaydedilir; sonraki turda kilitStopPct stopu otomatik taşır!
  offset += 3500; postMode = 'TAM'; stopFailOnce = true; sp.onPrice('SOLUSDT', cur.bid, cur.ask);
  const rTam = await sp._test.roiYonet(lot);
  assert.equal(reduceOrders.at(-1).quantity, '1', 'yalnız kalan 1 birim için emir gönderildi');
  assert.equal(rTam.kismi, false);
  assert.equal(lot.qty, 6);
  assert.equal(lot.roiAvci.adim, 1);
  assert.ok(lot.stopPx > 100, 'ilk stop taşıması hata verdiği için stop henüz girişin üstünde');

  offset += 2000; sp.onPrice('SOLUSDT', cur.bid, cur.ask);
  await sp._test.roiYonet(lot);
  assert.ok(lot.stopPx < 100, 'sonraki turda kilitStopPct üzerinden stop otomatik +%4 ROI kâr kilidine taşındı: ' + lot.stopPx);
});

test('R316 karneHesapla: kümülatif Net ROI (Sn), Bernoulli SPRT ve atlanan kalkan karşı-olgusal dolar karnesi', () => {
  const kayitlar = [
    { netUsd: 12, marginQuote: 40, roiAvci: { adim: 2, netRoi: 0.30, kalkan: ['TERS_TREND', 'KURUMSAL_AKIS'] } },
    { netUsd: -8, marginQuote: 40, roiAvci: { adim: 0, netRoi: -0.20, kalkan: ['TERS_TREND'] } },
    { netUsd: 20, marginQuote: 40, roiAvci: { adim: 2, netRoi: 0.50, kalkan: [] } }
  ];
  const k = R.karneHesapla(kayitlar);
  assert.equal(k.n, 3);
  assert.equal(k.kazanan, 2);
  assert.equal(k.netUsd, 24);
  assert.equal(k.kumulatifNetRoi, 0.60);
  assert.ok(k.sprtS > 0);
  assert.equal(k.kalkanKarne.TERS_TREND.keserdiN, 2);
  assert.equal(k.kalkanKarne.TERS_TREND.keserdiUsd, 4);
  assert.equal(k.kalkanKarne.TERS_TREND.kesmezdiN, 1);
  assert.equal(k.kalkanKarne.TERS_TREND.kesmezdiUsd, 20);
});
