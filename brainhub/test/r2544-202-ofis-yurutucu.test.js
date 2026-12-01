'use strict';
// R2544.202 (kullanıcı 30.11): "zararların nerede olduğuna odaklan, gerekirse yeni strateji geliştir"; "tek düze bakma, binbir varyasyon";
// "top 10'da bilinen ve bilinmeyen yöntemler, yüzlerce çalışanı olan profesyonel scalper ofisi gibi"; "SEN HAZIRLA" (gerçek emir yürütücüsü); kart en üstte ("KOY").
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const A = require('../anlik-hat'), O = require('../anlik-ordu'), { createAnlikExecutor } = require('../anlik-yurutucu');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
const html = read('office-dashboard/public/office.html'), osrv = read('office-dashboard/office-server.js'), lc = read('live-controller.js'), srv = read('server.js');

// ---- sahte borsa (TEST kâğıt / CANLI Binance aynı çağrılar) ----
function fakeTx(box, { levOk = [10, 12, 15, 20], stopOk = true } = {}) {
  const calls = [], pos = {}, trades = []; let aid = 100; const st = { closeFail: false, px: 100 };
  const fl = s => ({ symbol: s, filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1', maxQty: '1000000' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] });
  const tx = { calls, pos, trades, st,
    async _fetchJson(m, ep, o = {}) { const P = o.params || {}; calls.push([m, ep, { ...P }]);
      if (ep === '/fapi/v1/exchangeInfo') return { symbols: ['XUSDT', 'YUSDT', 'ZUSDT', 'WUSDT'].map(fl) };
      if (ep === '/fapi/v1/positionSide/dual') return { dualSidePosition: false };
      if (ep === '/fapi/v1/leverage') { const l = Number(P.leverage); if (!levOk.includes(l)) throw Object.assign(new Error('Leverage not valid'), { body: { code: -4028 } }); return { leverage: l }; }
      if (m === 'POST' && ep === '/fapi/v1/order') { const q = Number(P.quantity), buy = P.side === 'BUY';
        if (P.reduceOnly === 'true') { if (st.closeFail) throw new Error('ECONNRESET'); const p = pos[P.symbol]; if (!p) throw Object.assign(new Error('ReduceOnly Order is rejected.'), { body: { code: -2022 } });
          const real = (st.px - p.entry) * p.amt; delete pos[P.symbol]; trades.push({ symbol: P.symbol, side: P.side, qty: String(q), price: String(st.px), realizedPnl: String(real), commission: String(q * st.px * 0.0005), time: box.now });
          return { orderId: 2, executedQty: String(q), avgPrice: String(st.px) }; }
        pos[P.symbol] = { amt: buy ? q : -q, entry: st.px }; trades.push({ symbol: P.symbol, side: P.side, qty: String(q), price: String(st.px), realizedPnl: '0', commission: String(q * st.px * 0.0005), time: box.now });
        return { orderId: 1, executedQty: String(q), avgPrice: String(st.px) }; }
      if (ep === '/fapi/v1/userTrades') return trades.filter(t => t.symbol === P.symbol);
      if (ep === '/fapi/v3/positionRisk') return Object.entries(pos).map(([s, p]) => ({ symbol: s, positionSide: 'BOTH', positionAmt: String(p.amt) }));
      throw new Error('beklenmeyen çağrı ' + m + ' ' + ep); },
    async placeRunnerStop(a) { calls.push(['STOP', a.symbol, a.triggerPrice, a.quantity]); return stopOk ? { ok: true, algoId: aid++ } : { ok: false, reason: 'Order would immediately trigger.' }; },
    async placeTakeProfit(a) { calls.push(['TP', a.symbol, a.triggerPrice, a.quantity]); return { ok: true, algoId: aid++ }; },
    async cancelAlgoOrder(a) { calls.push(['CANCEL', a.algoId]); return { ok: true }; } };
  return tx;
}
function exec(opts = {}, txOpts) {
  const box = { now: Date.UTC(2026, 10, 30, 15), armed: true, test: true, exec: { test: true, live: false, gate: 'KURAL', marginQuote: 15, maxPositions: 5, leverage: 10, ...(opts.exec || {}) } };
  const tx = fakeTx(box, txOpts), events = [], tops = [];
  const ex = createAnlikExecutor({ transport: tx, credentials: () => ({ apiKey: 'uydurma', apiSecret: 'uydurma' }), credentialsReady: c => !!c, armed: () => box.armed, testMode: () => box.test,
    readExec: () => box.exec, clock: () => box.now, autoTimers: false, journal: (k, s, p) => events.push({ k, s, p }), topUp: async m => { tops.push(m); }, symbolBusy: s => s === 'WUSDT', ...(opts.extra || {}) });
  return { ex, tx, box, events, tops };
}
const lotArgs = (o = {}) => ({ sym: 'XUSDT', side: 'LONG', variant: 'V1', gate: 'KURAL', tpPct: 0.004, slPct: 0.004, maxMs: 60000, px: 100, ...o });
const orders = tx => tx.calls.filter(c => c[0] === 'POST' && c[1] === '/fapi/v1/order');

test('R2544.202 yürütücü: anahtarlar varsayılan KAPALI; TEST anahtarı CANLI\'yı açmaz; arm yoksa emir yok', async () => {
  assert.deepEqual(A.readConfig(fs.mkdtempSync(path.join(os.tmpdir(), 'x202-'))).exec, { test: false, live: false, gate: 'JEV_DUAYEN', marginQuote: 15, maxPositions: 5, leverage: 10, maxLeverage: 25, autoLive: false, liveBy: null, autoLiveAt: null });
  let t = exec({ exec: { test: false } }); assert.equal((await t.ex.open(lotArgs())).reason, 'ANLIK_EXEC_TEST_OFF'); assert.equal(orders(t.tx).length, 0);
  t = exec(); t.box.test = false; assert.equal((await t.ex.open(lotArgs())).reason, 'ANLIK_EXEC_LIVE_OFF', 'TEST açık, sistem CANLI: emir yok'); assert.equal(orders(t.tx).length, 0);
  t = exec(); t.box.armed = false; assert.equal((await t.ex.open(lotArgs())).reason, 'LIVE_NOT_ARMED'); assert.equal(orders(t.tx).length, 0);
  t = exec(); assert.equal((await t.ex.open(lotArgs({ gate: 'JEV' }))).reason, 'ANLIK_GATE_NOT_SELECTED');
  t = exec({ exec: { live: true } }); t.box.test = false; assert.equal((await t.ex.open(lotArgs())).ok, true, 'CANLI anahtarı açık + arm: emir gider');
});

test('R2544.202 yürütücü: tek piyasa emri, marj × kaldıraç; stop ve hedef borsada; TEST bakiye tamamlanır', async () => {
  const { ex, tx, events, tops } = exec(); const r = await ex.open(lotArgs());
  assert.equal(r.ok, true); const o = orders(tx); assert.equal(o.length, 1); assert.equal(o[0][2].type, 'MARKET'); assert.equal(o[0][2].quantity, '1.5', '15 $ × 10x / 100 = 1,5');
  const stop = tx.calls.find(c => c[0] === 'STOP'), tp = tx.calls.find(c => c[0] === 'TP'); assert.ok(Math.abs(stop[2] - 99.6) < 1e-9); assert.ok(Math.abs(tp[2] - 100.4) < 1e-9);
  assert.deepEqual(tops, [15]); assert.equal(events.find(e => e.k === 'ANLIK_GERCEK_ACILDI').p.leverage, 10);
  const st = ex.status(); assert.equal(st.open.length, 1); assert.equal(st.open[0].stopOnExchange, true); assert.equal(st.activeNow, true);
  // kaldıraç önceden hazırlanır: ikinci coin için yeniden sembol bilgisi indirilmez
  await ex.open(lotArgs({ sym: 'YUSDT' })); assert.equal(tx.calls.filter(c => c[1] === '/fapi/v1/exchangeInfo').length, 1);
});

test('R2544.202 yürütücü: süre dolunca ÖNCE kapatır SONRA borsadaki stop/hedefi siler; net borsanın defterinden', async () => {
  const { ex, tx, box, events } = exec(); await ex.open(lotArgs()); tx.st.px = 100.2; box.now += 60001; await ex.manage();
  const iClose = tx.calls.findIndex(c => c[1] === '/fapi/v1/order' && c[2].reduceOnly === 'true'), iCancel = tx.calls.findIndex(c => c[0] === 'CANCEL');
  assert.ok(iClose > 0 && iCancel > iClose, 'önce kapanış, sonra iptal');
  const k = events.find(e => e.k === 'ANLIK_GERCEK_KAPANDI').p; assert.equal(k.why, 'SURE'); assert.ok(Math.abs(k.grossUsd - 0.3) < 1e-6); assert.ok(k.feeUsd > 0); assert.ok(Math.abs(k.netUsd - (k.grossUsd - k.feeUsd)) < 1e-3, 'yuvarlama payı');
  assert.equal(ex.status().open.length, 0); assert.equal(ex.status().stats.TEST.n, 1);
});

test('R2544.202 yürütücü: borsada stop çalıştıysa lot kapanmış sayılır, artan emir silinir; kapanış hatasında stop yerinde kalır', async () => {
  let { ex, tx, box, events } = exec(); await ex.open(lotArgs());
  delete tx.pos.XUSDT; tx.trades.push({ symbol: 'XUSDT', side: 'SELL', qty: '1.5', price: '99.6', realizedPnl: '-0.6', commission: '0.07', time: box.now + 1000 });
  box.now += 3500; await ex.manage(); const k = events.find(e => e.k === 'ANLIK_GERCEK_KAPANDI').p; assert.equal(k.why, 'STOP'); assert.equal(tx.calls.filter(c => c[0] === 'CANCEL').length, 2);
  ({ ex, tx, box } = exec()); await ex.open(lotArgs()); tx.st.closeFail = true; box.now += 60001; await ex.manage();
  assert.equal(tx.calls.filter(c => c[0] === 'CANCEL').length, 0, 'kapanamadı: stop/hedef silinmedi'); assert.equal(ex.status().open.length, 1);
  tx.st.closeFail = false; box.now += 500; await ex.manage(); assert.equal(ex.status().open.length, 1, '2 sn dolmadan yeniden denemez');
  box.now += 2000; await ex.manage(); assert.equal(ex.status().open.length, 0, 'yeniden denedi, kapandı');
});

test('R2544.202 yürütücü: stop konamazsa lot hemen kapatılır; kaldıraç 10x altına inmez; lot sınırı ve dolu coin', async () => {
  let t = exec({}, { stopOk: false }); let r = await t.ex.open(lotArgs()); assert.equal(r.reason, 'ANLIK_STOP_PROTECTION_FAILED');
  assert.ok(orders(t.tx).some(c => c[2].reduceOnly === 'true')); assert.equal(t.ex.status().open.length, 0); assert.ok(t.events.some(e => e.k === 'ANLIK_GERCEK_IPTAL'));
  t = exec({ exec: { leverage: 20 } }, { levOk: [10] }); r = await t.ex.open(lotArgs()); assert.equal(r.ok, true); assert.equal(t.ex.status().open[0].leverage, 10);
  t = exec({}, { levOk: [5] }); r = await t.ex.open(lotArgs()); assert.equal(r.reason, 'ANLIK_LEVERAGE_UNDER_10X'); assert.equal(orders(t.tx).length, 0);
  t = exec({ exec: { maxPositions: 1 } }); await t.ex.open(lotArgs()); assert.equal((await t.ex.open(lotArgs({ sym: 'YUSDT' }))).reason, 'ANLIK_MAX_POSITIONS');
  t = exec(); await t.ex.open(lotArgs()); assert.equal((await t.ex.open(lotArgs())).reason, 'ANLIK_SYMBOL_BUSY'); assert.equal((await t.ex.open(lotArgs({ sym: 'WUSDT' }))).reason, 'ANLIK_SYMBOL_BUSY', 'başka hattın lotu');
  assert.equal(t.ex.hasOpen('xusdt'), true); assert.equal(t.ex.hasOpen('YUSDT'), false);
});

test('R2544.202 ofis: 19 yöntem × 162 ayar = 3078 çalışan; adlar tekil', () => {
  assert.equal(O.SIGNALS.length, 19); assert.equal(O.KURGU.length, 3078); assert.equal(new Set(O.KURGU.map(k => k.id)).size, 3078);
  for (const s of ['VWAP', 'BUYUK_EMIR', 'SIKISMA', 'EMILIM', 'KIRILIM', 'IGNE']) assert.ok(O.SIGNALS.some(x => x.s === s && x.side === 'LONG') && O.SIGNALS.some(x => x.s === s && x.side === 'SHORT'), s);
  const t = O.KURGU.find(k => k.id === 'DONUS_L|TERS|OYN2|H2|300s|TEYIT'); assert.equal(t.side, 'SHORT'); assert.equal(t.sure, 300e3);
});

test('R2544.202 lider: terfi ilk 30 işlemde artı + en iyi hariç artı; SÖZ ancak terfiden SONRA da artıda; son 30 eksi -> düşer', () => {
  const o = O.createOrdu({ market: { get: () => null, signal: () => false } }), k = O.KURGU[0], k2 = O.KURGU[1], k3 = O.KURGU[2], ev = [];
  const rec = (kk, n) => o._test.record(kk, n, n + 0.1, 0.1, 1);
  for (let i = 0; i < 29; i++) rec(k, i % 2 ? 1 : -0.5); assert.equal(o._test.st.get(k.id).phase, 'ADAY', '29 işlem: henüz değil');
  rec(k, 1); assert.equal(o._test.st.get(k.id).phase, 'TERFI');
  for (let i = 0; i < 19; i++) rec(k, 0.5); assert.equal(o._test.st.get(k.id).phase, 'TERFI'); rec(k, 0.5); assert.equal(o._test.st.get(k.id).phase, 'SOZ');
  for (let i = 0; i < 30; i++) rec(k, -0.2); assert.equal(o._test.st.get(k.id).phase, 'DUSTU');
  for (let i = 0; i < 29; i++) rec(k2, -0.3); rec(k2, 20); assert.equal(o._test.st.get(k2.id).phase, 'ADAY', 'tek büyük işlemle terfi yok (en iyi hariç eksi)');
  for (let i = 0; i < 30; i++) rec(k3, 0.2); assert.equal(o._test.st.get(k3.id).phase, 'TERFI'); for (let i = 0; i < 20; i++) rec(k3, -0.1); assert.equal(o._test.st.get(k3.id).phase, 'DUSTU', 'seçimden sonra eksi: şanstı');
  const s = o.status(); assert.equal(s.soz, 0); assert.equal(s.dustu, 2); assert.ok(s.secilenlerSonra.n >= 70); assert.ok(o.karne().note.includes('3078'));
});

test('R2544.202 ofis karnesi kaydedilir ve yeniden açılışta okunur (kurulum sayaçları sıfırlamaz)', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ordu202-')), k = O.KURGU[5];
  const o = O.createOrdu({ market: { get: () => null, signal: () => false }, dataDir: dir }); for (let i = 0; i < 31; i++) o._test.record(k, 0.4, 0.5, 0.1, 1); o.save();
  const o2 = O.createOrdu({ market: { get: () => null, signal: () => false }, dataDir: dir }), s = o2._test.st.get(k.id);
  assert.equal(s.n, 31); assert.equal(s.phase, 'TERFI'); assert.equal(s.oos.n, 1);
});

// ---- hat + ofis + yürütücü birlikte ----
function lane(cfgExtra = {}, executor = null) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'anlik202-')); fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5, ...cfgExtra }));
  const box = { now: Date.UTC(2026, 10, 30, 15) };
  const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, executor,
    jevPreauth: async () => ({ ok: true, called: true, perms: { XUSDT: { long: true, short: false, choice: 'LONG_OK' } } }) });
  const t = l._test; t.setTop(['XUSDT']);
  const feed = () => { for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '300', A: '50' }, box.now); t.onAgg({ s: 'XUSDT', p: '100.01', q: '20', m: false }, box.now); } };
  return { l, t, box, feed };
}
const fakeExec = () => { const opens = []; return { opens, open: async a => { opens.push(a); return { ok: true }; }, warm: async () => {}, hasOpen: () => false, status: () => ({ version: 'x', enabled: { test: true, live: false }, gate: 'KURAL', activeNow: true, open: [], recent: [], stats: {}, skips: {} }) }; };

test('R2544.202 hat: seçilen kapı açtığı AN yürütücüye gider (yalnız o kapı); ofis aynı sinyalde çalışanlarını açar, TEYİT 2 sn sonra girer', async () => {
  const fx = fakeExec(), { l, t, box, feed } = lane({ exec: { gate: 'KURAL' } }, fx); feed(); t.tick(box.now);
  const o1 = t.ordu.status(); assert.ok(o1.acik > 0, 'HEMEN girişliler açıldı'); assert.ok(o1.bekleyen > 0, 'BEKLE ve TEYİT bekliyor');
  t.onAgg({ s: 'XUSDT', p: '99.99', q: '1', m: true }, box.now + 10); // bekleyen emirler dolar
  assert.ok(fx.opens.length >= 1 && fx.opens.every(a => a.gate === 'KURAL'), 'yalnız KURAL kapısı'); assert.ok(fx.opens.every(a => a.facts && a.px > 0));
  const before = t.ordu.status().acik; box.now += 2100; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '300', A: '50' }, box.now); t.tick(box.now);
  assert.ok(t.ordu.status().acik > before, 'fiyat ters gitmedi: TEYİT girişleri açıldı');
  const st = l.status(); assert.equal(st.orders, true); assert.equal(st.live.available, true); assert.ok(st.ordu.kurgu === 3078); assert.ok(st.executor);
});

test('R2544.202 LİDER kapısı: yalnız SÖZ sahibi ve piyasa emirli çalışan yürütülür; JEV_LIDER taze JEV izni ister', async () => {
  for (const gate of ['LIDER', 'JEV_LIDER']) { const fx = fakeExec(), { t, box, feed } = lane({ exec: { gate } }, fx);
    const soz = 'DENGESIZLIK_L|ASIL|SABIT|H1|60s|HEMEN', bekle = 'DENGESIZLIK_L|ASIL|SABIT|H1|60s|BEKLE'; t.ordu._test.st.get(soz).phase = 'SOZ'; t.ordu._test.st.get(bekle).phase = 'SOZ';
    feed(); t.tick(box.now); t.onAgg({ s: 'XUSDT', p: '99.99', q: '1', m: true }, box.now + 10);
    const mine = fx.opens.filter(a => a.gate === gate);
    if (gate === 'LIDER') { assert.deepEqual(mine.map(a => a.variant), [soz], 'SÖZ + HEMEN yürütülür, BEKLE yürütülmez'); assert.equal(mine[0].maxMs, 60000); }
    else { assert.equal(mine.length, 0, 'JEV izni yokken lider de girmez');
      box.now += 70000; t.tick(box.now); box.now += 61000; await t.jevRound(); feed(); t.tick(box.now); /* lot süreden kapandı, 60 sn bekleme geçti, izin taze */ assert.deepEqual(fx.opens.filter(a => a.gate === gate).map(a => a.variant), [soz], 'JEV LONG izni verdi: girer'); } }
});

test('R2544.202 yeni yöntemler canlı veri biçiminde doğru tetiklenir (ve tersinde tetiklenmez)', () => {
  const { t } = lane(), now = Date.UTC(2026, 10, 30, 16);
  const X = (mid, extra = {}) => ({ bid: mid - 0.005, ask: mid + 0.005, bq: 10, aq: 10, mids: [], trades: [], liq: [], ...extra });
  const path_ = (x, pts) => { for (const [ago, m] of pts) x.mids.push({ t: now - ago, m }); x.mids.sort((a, b) => a.t - b.t); };
  const tr = (x, ago, p, qv, sell) => { x.trades.push({ t: now - ago, p, qv, sell }); x.trades.sort((a, b) => a.t - b.t); };
  // KIRILIM AL: 60 sn'de +%0,6, zirvede, alış 2 katı
  let x = X(100.6); path_(x, [[70e3, 100], [60e3, 100], [30e3, 100.3], [0, 100.6]]); tr(x, 5e3, 100.5, 3000, false); tr(x, 4e3, 100.5, 1000, true);
  assert.equal(t.signal({ sig: 'KIRILIM', side: 'LONG' }, x, now), true); x.trades = []; tr(x, 5e3, 100.5, 1000, false); tr(x, 4e3, 100.5, 1000, true);
  assert.equal(t.signal({ sig: 'KIRILIM', side: 'LONG' }, x, now), false, 'akış dengeli: kırılım yok');
  // İĞNE AL: 5 sn'de -%0,85, son 1 sn dibin üstünde
  x = X(99.15); path_(x, [[6e3, 100], [5e3, 100], [800, 99.0], [0, 99.15]]); assert.equal(t.signal({ sig: 'IGNE', side: 'LONG' }, x, now), true);
  x = X(99.0); path_(x, [[6e3, 100], [5e3, 100], [800, 99.1], [0, 99.0]]); assert.equal(t.signal({ sig: 'IGNE', side: 'LONG' }, x, now), false, 'hâlâ düşüyor');
  // VWAP AL: 5 dk ortalama 100, fiyat 99,3, son 5 sn alış
  x = X(99.3); path_(x, [[300e3, 100], [0, 99.3]]); for (let i = 0; i < 20; i++) tr(x, 290e3 - i * 10e3, 100, 1000, i % 2 === 0); tr(x, 2e3, 99.3, 500, false);
  assert.equal(t.signal({ sig: 'VWAP', side: 'LONG' }, x, now), true); assert.equal(t.signal({ sig: 'VWAP', side: 'SHORT' }, x, now), false);
  // BÜYÜK EMİR AL: 60 küçük işlem + son 1 sn'de 6000 $ alış, fiyat sakin
  x = X(100); path_(x, [[20e3, 100], [0, 100]]); for (let i = 0; i < 60; i++) tr(x, 280e3 - i * 4e3, 100, 100, i % 2 === 0); tr(x, 1000, 100, 6000, false);
  assert.equal(t.signal({ sig: 'BUYUK_EMIR', side: 'LONG' }, x, now), true); assert.equal(t.signal({ sig: 'BUYUK_EMIR', side: 'SHORT' }, x, now), false);
  // SIKIŞMA AL: 5 dk aralık %2, son 60 sn %0,2; fiyat dar aralığın tepesinde, alış 1,5 katı
  x = X(100.2); path_(x, [[310e3, 99], [250e3, 101], [150e3, 99], [61e3, 100.5], [55e3, 100], [20e3, 100.1], [0, 100.2]]); tr(x, 3e3, 100.2, 3000, false); tr(x, 2e3, 100.2, 1000, true);
  assert.equal(t.signal({ sig: 'SIKISMA', side: 'LONG' }, x, now), true); assert.equal(t.signal({ sig: 'SIKISMA', side: 'SHORT' }, x, now), false);
  // EMİLİM AL: 10 sn'de 20 000 $ satış, 5 000 $ alış, fiyat düşmemiş
  x = X(100.05); path_(x, [[12e3, 100], [10e3, 100], [0, 100.05]]); tr(x, 8e3, 100, 20000, true); tr(x, 6e3, 100, 5000, false);
  assert.equal(t.signal({ sig: 'EMILIM', side: 'LONG' }, x, now), true); x.mids.push({ t: now, m: 99.9 }); x.bid = 99.895; x.ask = 99.905;
  assert.equal(t.signal({ sig: 'EMILIM', side: 'LONG' }, x, now), false, 'fiyat düştü: emilim yok');
});

test('R2544.202 çekirdek: ANLIK lotu Normal sistemin incelemesine ve lot sayımına girmez; yürütücü bağlı; ayar aralık dışı reddedilir', () => {
  assert.match(lc, /!activeBurstFor\(p\.symbol\)&&!activeTop3For\(p\.symbol\)&&!activeAnlikFor\(p\.symbol\)/);
  assert.equal((lc.match(/!activeTop3For\(p\.symbol\)&&!activeAnlikFor\(p\.symbol\)\)/g) || []).length >= 2, true);
  assert.match(lc, /anlikExec:\(anlikExec=createAnlikExecutor\(\{transport,credentials:\(\)=>currentCredentials\(\),credentialsReady,armed:\(\)=>armedNow\(\),testMode:\(\)=>testModeNow\(\)/);
  assert.match(srv, /executor:live\.anlikExec/); assert.match(srv, /live\.anlikExec\?\.start\?\.\(\)/);
  assert.match(srv, /ANLIK_EXEC_INVALID: /); assert.match(srv, /bad\.push\('marj 5-1000 \$'\)/); assert.match(srv, /bad\.push\('kaldıraç 10-25x'\)/);
  for (const f of ['manage.ps1', path.join('jev-brain', 'JEV-DEPLOY.ps1')]) assert.ok(read(f).includes("'anlik-hat.js','anlik-ordu.js','anlik-yurutucu.js'"), f);
});

test('R2544.202 Office: kart en üstte; SCALPER OFİSİ ve yürütücü kutuları; CANLI açmadan önce dürüstlük sorusu; yalnız izinli alanlar çekirdeğe gider', () => {
  const a = html.indexOf('id="walletCard"'), b = html.indexOf('id="anlikCard"'), c = html.indexOf('id="ccCard"'); assert.ok(a < b && b < c, 'cüzdan < ANLIK < komuta');
  for (const x of ['SCALPER OFİSİ — ${o.kurgu} çalışan', 'seçilenlerin seçimden SONRA', 'Gerçek yürütücü', 'id="anExTest"', 'id="anExLive"', 'id="anExSave"', "const ofName=id=>"]) assert.ok(html.includes(x), x);
  assert.match(html, /if\(liveSwitch&&patch\.live===true\)\{[\s\S]{0,1200}if\(!confirm\(`CANLI yürütücüyü AÇMAK üzeresin/);
  assert.match(html, /Kenar kanıtlı mı\?/); assert.match(html, /wcPost\('\/api\/control\/anlik',\{exec:patch\}\)/);
  assert.match(html, /ORDU_SOZ:\['s','Scalper ofisi: çalışan SÖZ aldı'\]/); assert.match(html, /ANLIK_GERCEK_KAPANDI:\['g','ANLIK yürütücü: lot kapandı'\]/);
  const m = osrv.match(/'\/api\/control\/anlik': (b => \{[\s\S]*?\}; \}),\n/); assert.ok(m); const f = eval(m[1]);
  assert.deepEqual(f({ enabled: true }), { enabled: true });
  assert.deepEqual(f({ exec: { live: true, gate: 'JEV_LIDER', marginQuote: '15', apiKey: 'x', test: 'yes' } }), { exec: { live: true, gate: 'JEV_LIDER', marginQuote: '15' } }, 'yalnız izinli alanlar, tipi doğru olanlar');
  assert.deepEqual(f({ exec: { gate: 'x; rm' } }), {});
});
