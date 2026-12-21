'use strict';
// R2544.311 ALG-1 maker-öncelikli giriş + GELECEK canlı. Sahte borsa: yalnız uydurma anahtarlar, gerçek ağ yok.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig } = require('../spartacus');
const { BinanceLiveTransport, PaperExchange, writeTradingMode } = require('../binance-live-transport');

function fixture({ maker = 'full', taker = 'fill', limit = false, book = { bid: 99.99, ask: 100.01, bq: 100, aq: 100 }, side = 'LONG', cfg = {}, stopFailFirst = false, makerPostErr = null, freshBook = null, readsFail = false, takerErr = null, stopAckLost = false, closedAt = null, makerPostDelayMs = 0, rttMs = 0, bookMs = 0 } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r311-maker-'));
  const dataDir = path.join(root, 'data');
  const at = Date.parse('2026-12-15T10:20:00+03:00');
  // R2544.313: bu dosya R311/R312 maker davranışını eski taker ile sınar (fren kapalı); fren açık yol test/spartacus-r313-kovalama-freni.test.js
  const policy = writeConfig(root, { commanderScan: true, test: true, live: true, marginQuote: 20, leverage: 10, entryMode: limit ? 'SMART_LIMIT' : 'MARKET', kovalamaFreni: false, ...cfg });
  const cand = { sym: 'SOLUSDT', side, setup: 'JEV_COMMANDER_15M', px: 100, stopPct: 0.01, targetPct: 0.02, closedAt: closedAt ?? at - 300001 };
  let offset = 0, pos = 0, mk = null, resolved = false, disarmed = false, stopTry = 0, readsDown = readsFail, tk = null, tkDone = null, stopCancels = 0;
  const calls = [], stops = [];
  const S = side === 'LONG' ? 1 : -1;
  const opts = {
    root, dataDir, clock: () => at + offset, autoTimers: false, armed: () => !disarmed,
    ...(freshBook ? { fetchBook: async () => { offset += bookMs; return freshBook; } } : {}), testMode: () => false,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    bekle: ms => new Promise(r => setImmediate(() => { offset += ms; r(); })), // saat beklemenin SONUNDA ilerler: yarışı hızlı gelen defter kazanır
    transport: {
      async _fetchJson(method, endpoint, { params = {}, validateSizing } = {}) {
        calls.push({ method, endpoint, params: { ...params }, at: offset });
        const izinVar = validateSizing ? validateSizing().ok : true; // gerçek istemci izni gönderimden hemen önce sınar
        if (rttMs) offset += rttMs; // istek gidiş-dönüş süresi
        if (endpoint === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: cand.sym, filters: [
          { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (endpoint === '/fapi/v1/leverage') return { leverage: 10 };
        if (endpoint === '/fapi/v1/order' && method === 'POST') {
          assert.equal(izinVar, true);
          if (params.timeInForce === 'GTX') {
            assert.match(params.newClientOrderId, /^SPK/);
            if (makerPostDelayMs) offset += makerPostDelayMs;
            if (makerPostErr) throw makerPostErr;
            if (maker === 'reject') throw Object.assign(new Error('post only'), { requestSent: true, body: { code: -5022 } });
            mk = { symbol: cand.sym, clientOrderId: params.newClientOrderId, orderId: 901, status: 'NEW', executedQty: '0', avgPrice: '0', price: params.price, qty: Number(params.quantity) };
            return { ...mk };
          }
          const q = Number(params.quantity);
          if (takerErr) throw takerErr;
          if (taker === 'lost') { tk = { symbol: cand.sym, clientOrderId: params.newClientOrderId, orderId: 902, status: 'EXPIRED', executedQty: '0', avgPrice: '0' }; throw Object.assign(new Error('cevap kayboldu'), { requestSent: true }); }
          if (taker === 'zero') return { symbol: cand.sym, clientOrderId: params.newClientOrderId, orderId: 902, status: 'EXPIRED', executedQty: '0', avgPrice: '0' };
          pos += S * q;
          tkDone = { symbol: cand.sym, clientOrderId: params.newClientOrderId, orderId: 902, status: 'FILLED', executedQty: String(q), avgPrice: side === 'LONG' ? '100.01' : '99.99' };
          return { ...tkDone };
        }
        if (endpoint === '/fapi/v1/order' && method === 'GET') {
          if (/^SPK/.test(params.origClientOrderId)) {
            if ((maker === 'unknown' || readsDown) && !resolved) throw new Error('ağ yok');
            if (!mk) throw Object.assign(new Error('yok'), { body: { code: -2013 } });
            if (mk.status === 'NEW' && maker === 'full') { mk.status = 'FILLED'; mk.executedQty = String(mk.qty); mk.avgPrice = mk.price; pos += S * mk.qty; }
            if (mk.status === 'NEW' && (maker === 'disarm' || maker === 'disarmPartial')) { disarmed = true; if (maker === 'disarmPartial') { mk.status = 'PARTIALLY_FILLED'; mk.executedQty = '1'; mk.avgPrice = mk.price; pos += S * 1; } return { ...mk }; }
            if (mk.status === 'NEW' && maker === 'partial') { mk.status = 'PARTIALLY_FILLED'; mk.executedQty = '1'; mk.avgPrice = mk.price; pos += S * 1; }
            return { ...mk };
          }
          if (tkDone && params.origClientOrderId === tkDone.clientOrderId) return { ...tkDone }; // gerçek borsa dolmuş emri sorguda döndürür
          if (tk) { if (!resolved) throw new Error('ağ yok'); return { ...tk }; }
          throw Object.assign(new Error('yok'), { body: { code: -2013 } });
        }
        if (endpoint === '/fapi/v1/order' && method === 'DELETE') {
          if (maker === 'unknown' && !resolved) throw new Error('ağ yok');
          if (!mk || !['NEW', 'PARTIALLY_FILLED'].includes(mk.status)) throw Object.assign(new Error('bilinmeyen'), { body: { code: -2011 } });
          mk.status = 'CANCELED'; return { ...mk };
        }
        if (endpoint === '/fapi/v1/algoOrder' && method === 'GET') {
          if (stopAckLost && !resolved) throw new Error('ağ yok');
          if (!stops.length) throw Object.assign(new Error('yok'), { body: { code: -2013 } });
          const s = stops[stops.length - 1];
          return { symbol: cand.sym, clientAlgoId: s?.clientAlgoId, algoId: 71, algoStatus: 'NEW', side: side === 'LONG' ? 'SELL' : 'BUY', positionSide: 'BOTH', orderType: 'STOP_MARKET', quantity: String(s?.quantity), triggerPrice: String(s?.triggerPrice), reduceOnly: true };
        }
        if (endpoint === '/fapi/v3/positionRisk') return pos ? [{ symbol: cand.sym, positionSide: 'BOTH', positionAmt: String(Number(pos.toPrecision(12))) }] : [];
        return {};
      },
      async cancelAlgoOrder() { stopCancels++; return { ok: true }; },
      async placeRunnerStop(stop) { stopTry++; if (stopAckLost && stopTry === 1) { stops.push({ ...stop }); return { ok: false, requestSent: true, reason: 'TIMEOUT' }; } if (stopFailFirst && stopTry === 1) return { ok: false, requestSent: true, reason: 'LOST_STOP_ACK' }; stops.push({ ...stop }); return { ok: true, algoId: 71 }; }
    }
  };
  const open = sp => sp.openLot({ cand, book, signalClosedAt: cand.closedAt, entryStyle: limit ? 'SMART_LIMIT' : 'MARKET_NOW', leverageWant: 10, commanderPermit: { mode: 'LIVE', policy } });
  const lotFile = () => JSON.parse(fs.readFileSync(path.join(dataDir, 'spartacus', 'spartacus-open.json'), 'utf8'));
  const lotRow = () => { const j = lotFile(); const rows = Array.isArray(j) ? j : (j.lots || Object.values(j)); return rows.find(r => r && r.sym === cand.sym); };
  return { opts, open, calls, stops, lotRow, elapsed: () => offset, advance: ms => { offset += ms; }, stopCancels: () => stopCancels, resolve: () => { resolved = true; readsDown = false; }, setMaker: m => { maker = m; }, pos: () => pos, setPos: v => { pos = v; }, root, dataDir, stopTry: () => stopTry };
}
const posts = f => f.calls.filter(c => c.method === 'POST' && c.endpoint === '/fapi/v1/order');

test('R311 maker tam dolum: taker gönderilmez, lot maker fiyatından açılır, stop toplam miktara', async () => {
  const f = fixture({ maker: 'full' });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  const p = posts(f);
  assert.equal(p.length, 1);
  assert.equal(p[0].params.timeInForce, 'GTX');
  assert.equal(p[0].params.price, '100', 'makas 2 tick → bid + 1 tick (99,99 + 0,01)');
  assert.equal(f.stops.length, 1);
  assert.equal(f.stops[0].quantity, 1.999);
  const lot = f.lotRow();
  assert.equal(lot.makerGiris.tek, true);
  assert.equal(lot.makerGiris.oran, 1);
  assert.equal(lot.entryOrderId, '901');
  const st = sp.status().spartacus?.makerGiris || sp.status().makerGiris;
  assert.equal(st.tam, 1);
  assert.equal(st.deneme, 1);
  assert.ok(st.tasarrufUsd > 0);
  assert.ok(f.elapsed() <= 300, 'dolum ilk yoklamada görüldü, 3 sn beklenmedi');
  assert.equal(sp.status().commanderPending.length, 0, 'bekleyen kayıt kapandı (açık lot komutan riski sayılır, o doğru)');
});

test('R311 maker dolmadı: 3 sn sonra iptal + son durum sorgusu, tam miktar taker ile girer', async () => {
  const f = fixture({ maker: 'none' });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  const p = posts(f);
  assert.equal(p.length, 2);
  assert.equal(p[1].params.quantity, '1.999');
  assert.equal(p[1].params.type, 'MARKET');
  const iptalIdx = f.calls.findIndex(c => c.method === 'DELETE');
  assert.ok(iptalIdx > 0, 'iptal gönderildi');
  assert.ok(f.calls.slice(iptalIdx + 1).some(c => c.method === 'GET' && /^SPK/.test(c.params.origClientOrderId || '')), 'iptalden sonra durum sorgulandı');
  assert.ok(f.calls[iptalIdx].at >= 3000 && f.calls[iptalIdx].at <= 3300, 'en çok ~3 sn beklendi: ' + f.calls[iptalIdx].at);
  assert.equal(f.stops[0].quantity, 1.999);
  const lot = f.lotRow();
  assert.equal(lot.makerGiris.oran, 0);
  assert.equal(lot.entryOrderIds, null);
  assert.equal((sp.status().spartacus?.makerGiris || sp.status().makerGiris).bos, 1);
});

test('R311 kısmi maker dolumu: beklemeden iptal, kalan taker, tek lot ve iki giriş emri kimliği', async () => {
  const f = fixture({ maker: 'partial' });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  const p = posts(f);
  assert.equal(p.length, 2);
  assert.equal(p[1].params.quantity, '0.999', 'kalan = 1,999 − 1');
  assert.ok(f.elapsed() < 1500, 'kısmi dolumda 3 sn beklenmedi: ' + f.elapsed());
  assert.equal(f.stops.length, 1);
  assert.equal(f.stops[0].quantity, 1.999, 'stop toplam miktara');
  const lot = f.lotRow();
  assert.deepEqual(lot.entryOrderIds, ['901', '902']);
  assert.ok(Math.abs(lot.makerGiris.oran - 1 / 1.999) < 1e-3);
  const beklenenEp = (100 * 1 + 100.01 * 0.999) / 1.999;
  assert.ok(Math.abs(lot.entryPrice - beklenenEp) < 1e-6, 'ağırlıklı giriş fiyatı ' + lot.entryPrice);
  assert.equal((sp.status().spartacus?.makerGiris || sp.status().makerGiris).kismi, 1);
});

test('R311 -5022 (maker olamaz): beklemeden taker, durum sorgusu yok', async () => {
  const f = fixture({ maker: 'reject' });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(posts(f).length, 2);
  assert.equal(f.elapsed(), 0);
  assert.equal(f.calls.some(c => c.method === 'GET' && /^SPK/.test(c.params.origClientOrderId || '')), false);
  assert.equal((sp.status().spartacus?.makerGiris || sp.status().makerGiris).red, 1);
});

test('R311 durum belirsiz: taker GÖNDERİLMEZ (çift pozisyon yok), kurtarma dolanı stoplu lota çevirir', async () => {
  const f = fixture({ maker: 'unknown' });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.reason, 'SPARTACUS_MAKER_STATE_UNKNOWN');
  assert.equal(posts(f).length, 1, 'yalnız maker emri gitti');
  assert.equal(sp.hasCommanderExposure(), true);
  assert.equal(sp.status().commanderPending.length, 1);
  // borsa geri geldi: emir kısmen dolup iptal edilmiş
  f.resolve(); f.setMaker('partial');
  const restarted = createSpartacus(f.opts);
  await restarted.manageTick();
  assert.equal(posts(f).length, 1, 'kurtarmada da taker yok');
  assert.equal(f.stops.length, 1);
  assert.equal(f.stops[0].quantity, 1);
  assert.equal(restarted.status().commanderPending.length, 0);
  assert.equal(restarted.status().open[0].qty, 1);
  assert.equal((restarted.status().spartacus?.makerGiris || restarted.status().makerGiris).kurtarilan, 1);
});

test('R311 maker kısmi + taker IOC hiç dolmadı: dolan maker kısmı stoplu lot olur (yetim pozisyon yok)', async () => {
  const f = fixture({ maker: 'partial', taker: 'zero', limit: true });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(f.stops.length, 1);
  assert.equal(f.stops[0].quantity, 1);
  assert.equal(f.lotRow().makerGiris.tek, true);
});

test('R311 fiyat seçimi: makas 1 tick → en iyi fiyat; SHORT makas 2 tick → ask − 1 tick; kapalıysa GTX yok', async () => {
  const a = fixture({ maker: 'full', book: { bid: 100, ask: 100.01, bq: 100, aq: 100 } });
  await a.open(createSpartacus(a.opts));
  assert.equal(posts(a)[0].params.price, '100');
  const b = fixture({ maker: 'full', side: 'SHORT' });
  await b.open(createSpartacus(b.opts));
  assert.equal(posts(b)[0].params.price, '100', '100,01 − 0,01');
  assert.equal(posts(b)[0].params.side, 'SELL');
  const c = fixture({ maker: 'full', cfg: { makerGiris: false } });
  const rc = await c.open(createSpartacus(c.opts));
  assert.equal(rc.ok, true);
  assert.equal(posts(c).length, 1);
  assert.equal(posts(c)[0].params.timeInForce, undefined, 'eski yol: doğrudan taker');
});

test('R311 TEST kâğıt borsa: GTX karşıyı geçerse -5022, bekler, karşı fiyat gelince maker komisyonuyla dolar, iptal edilir', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r311-paper-'));
  writeTradingMode(root, { mode: 'TEST' });
  let px = { bid: 99.99, ask: 100.01 };
  const paper = new PaperExchange({ root, autoTick: false, priceOf: async () => px });
  let real = 0;
  const tr = new BinanceLiveTransport({ registry: { consume() {} }, fetchImpl: async () => { real++; throw new Error('gerçek ağ yok'); } }).attachPaper(paper);
  const post = q => tr._fetchJson('POST', '/fapi/v1/order', { signed: true, params: q });
  const get = q => tr._fetchJson('GET', '/fapi/v1/order', { signed: true, params: q });
  const del = q => tr._fetchJson('DELETE', '/fapi/v1/order', { signed: true, params: q });
  const base = { symbol: 'SOLUSDT', type: 'LIMIT', timeInForce: 'GTX', side: 'BUY', quantity: '1' };
  await assert.rejects(post({ ...base, price: '100.01', newClientOrderId: 'SPKx1' }), e => Number(e?.body?.code) === -5022);
  const o = await post({ ...base, price: '100', newClientOrderId: 'SPKx2' });
  assert.equal(o.status, 'NEW');
  assert.equal((await get({ symbol: 'SOLUSDT', origClientOrderId: 'SPKx2' })).status, 'NEW', 'gerçek defter fiyatımıza gelmedi → dolmaz (tutucu)');
  px = { bid: 99.98, ask: 100 };
  const g = await get({ symbol: 'SOLUSDT', origClientOrderId: 'SPKx2' });
  assert.equal(g.status, 'FILLED');
  assert.equal(Number(g.avgPrice), 100);
  const tr2 = paper.state.trades.find(t => String(t.orderId) === String(o.orderId));
  assert.equal(tr2.maker, true);
  assert.ok(Math.abs(Number(tr2.commission) - 100 * 0.0002) < 1e-9, 'maker komisyonu %0,02');
  await assert.rejects(del({ symbol: 'SOLUSDT', origClientOrderId: 'SPKx2' }), e => Number(e?.body?.code) === -2011);
  const o3 = await post({ ...base, side: 'SELL', price: '100.01', newClientOrderId: 'SPKx3' });
  assert.equal(o3.status, 'NEW');
  assert.equal((await del({ symbol: 'SOLUSDT', origClientOrderId: 'SPKx3' })).status, 'CANCELED');
  assert.equal((await get({ symbol: 'SOLUSDT', origClientOrderId: 'SPKx3' })).status, 'CANCELED');
  assert.equal(real, 0);
});

test('R311 GELECEK canlı: varsayılan JEV kanıtı + LİDER; gelecekCanli:false eski 30 sonuç kuralı', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r311-gel-'));
  writeConfig(root, { commanderScan: true });
  const a = createSpartacus({ root, dataDir: path.join(root, 'data'), autoTimers: false });
  const t = a._test.gelecekTerfi();
  assert.equal(t.terfi, true);
  assert.equal(t.canli, true);
  const root2 = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r311-gel2-'));
  writeConfig(root2, { commanderScan: true, gelecekCanli: false });
  const b = createSpartacus({ root: root2, dataDir: path.join(root2, 'data'), autoTimers: false });
  assert.equal(b._test.gelecekTerfi().terfi, false);
});

test('R311 kaynak: kapanış komisyonu ve kısmi kâr kanıtı bütün giriş emirlerini sayar; Office maker karnesi', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.match(src, /const girisIds = \[\.\.\.new Set\(\[l\.entryOrderId, \.\.\.\(Array\.isArray\(l\.entryOrderIds\)/);
  assert.match(src, /for \(const oid of girisIds\)/);
  assert.match(src, /idSet=new Set\(\(Array\.isArray\(id\)\?id:\[id\]\)\.map\(String\)\)/);
  assert.match(src, /const MAKER_GIRIS = \{ bekleMs: 3000, yoklamaMs: 300/);
  const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(html, /💧 MAKER GİRİŞ/);
  assert.match(html, /CANLI: JEV\\'e kanıt \+ LİDER/);
  assert.match(src, /preGelecek\?\{gelecek:\{LONG:preGelecek\.LONG/, 'GELECEK doğrudan evidence.agents.gelecek olarak JEV paketine girer');
  assert.match(src, /alphaStore\.addAgentP\(sym, closedAt, 'GELECEK', pb, rowAt\) \|\| hadPreGelecek/, 'GELECEK CANLI iken gelecekTahmin sayacı sıfırda takılmaz');
});

// ---------- gözden geçirme bulgularının gerileme testleri ----------
test('R311 bulgu 1: yalnız-maker lotun stopu ilk denemede kaybolursa kurtarma takılmaz; stop aynı kimlikle yeniden konur, lot açılır', async () => {
  const f = fixture({ maker: 'full', stopFailFirst: true });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.reason, 'SPARTACUS_COMMANDER_STOP_PENDING');
  assert.equal(sp.status().commanderPending[0].phase, 'STOP');
  const re = createSpartacus(f.opts);
  await re.manageTick();
  assert.equal(re.status().commanderPending.length, 1, '45 sn dolmadan aynı stop yeniden gönderilmez');
  f.advance(45001);
  await re.manageTick();
  assert.equal(f.stopTry(), 2);
  assert.equal(f.stops[0].quantity, 1.999);
  assert.equal(re.status().commanderPending.length, 0);
  assert.equal(re.status().open[0].qty, 1.999);
  assert.equal(re.status().open[0].stopOnExchange, true);
  assert.equal(posts(f).length, 1, 'taker hiç gitmedi');
});

test('R311 bulgu 3: beklerken arm kapanırsa maker hemen iptal, taker yok; kısmi dolum varsa stoplu lot', async () => {
  const a = fixture({ maker: 'disarm' });
  const ra = await a.open(createSpartacus(a.opts));
  assert.equal(ra.reason, 'SPARTACUS_COMMANDER_POLICY_CHANGED');
  assert.equal(posts(a).length, 1);
  assert.ok(a.elapsed() < 1500, 'beklemeden iptal: ' + a.elapsed());
  assert.ok(a.calls.some(c => c.method === 'DELETE'));
  const b = fixture({ maker: 'disarmPartial' });
  const sb = createSpartacus(b.opts);
  const rb = await b.open(sb);
  assert.equal(rb.ok, true, JSON.stringify(rb));
  assert.equal(posts(b).length, 1, 'kalan için taker gitmedi');
  assert.equal(b.stops[0].quantity, 1, 'dolan kısım korundu');
});

test('R311 bulgu 4: maker beklerken fiyat kaçtıysa taker kovalamaz (kayma kapısı taze defterle)', async () => {
  const f = fixture({ maker: 'none', freshBook: { bid: 100.6, ask: 100.62, bq: 100, aq: 100 } });
  const r = await f.open(createSpartacus(f.opts));
  assert.equal(r.reason, 'SPARTACUS_PRICE_DRIFT_STALE');
  assert.equal(posts(f).length, 1, 'yalnız maker emri');
  const g = fixture({ maker: 'none', freshBook: { bid: 100.01, ask: 100.03, bq: 100, aq: 100 } });
  const rg = await g.open(createSpartacus(g.opts));
  assert.equal(rg.ok, true, 'küçük kayma: taker girer');
  assert.equal(posts(g).length, 2);
});

test('R311 bulgu 6a: borsa maker emrini 4xx ile reddederse (ör. -1021) beklemeden taker; zaman aşımı belirsiz sayılır', async () => {
  const f = fixture({ maker: 'none', makerPostErr: Object.assign(new Error('BINANCE_HTTP_400'), { status: 400, requestSent: true, body: { code: -1021 } }) });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(f.elapsed(), 0);
  assert.equal(posts(f).length, 2);
  assert.equal((sp.status().spartacus?.makerGiris || sp.status().makerGiris).red, 1);
  const g = fixture({ maker: 'unknown', makerPostErr: Object.assign(new Error('BINANCE_HTTP_503'), { status: 503, requestSent: true, body: { code: -1007 } }) });
  const rg = await g.open(createSpartacus(g.opts));
  assert.equal(rg.reason, 'SPARTACUS_MAKER_STATE_UNKNOWN', 'zaman aşımı: taker gönderilmez');
  assert.equal(posts(g).length, 1);
});

test('R311 bulgu 6c: kurtarmada emir okunamıyorsa kör iptal gönderilir', async () => {
  const f = fixture({ maker: 'unknown' });
  const sp = createSpartacus(f.opts);
  await f.open(sp);
  const n0 = f.calls.filter(c => c.method === 'DELETE').length;
  await createSpartacus(f.opts).manageTick();
  assert.ok(f.calls.filter(c => c.method === 'DELETE').length > n0, 'okuma yokken de iptal denendi');
  assert.equal(posts(f).length, 1);
});

test('R311 bulgu 9: bozuk karne dosyası lot kurulmasını durdurmaz; karne TEST ve CANLI ayrı', async () => {
  const f = fixture({ maker: 'full' });
  fs.mkdirSync(path.join(f.dataDir, 'spartacus'), { recursive: true });
  fs.writeFileSync(path.join(f.dataDir, 'spartacus', 'maker-giris-karne.json'), JSON.stringify({ LIVE: { son: 'bozuk', girisN: 'x', tam: 5 }, TEST: 7 }));
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(sp.status().open.length, 1);
  const st = sp.status().spartacus?.makerGiris || sp.status().makerGiris;
  assert.equal(st.mod, 'LIVE');
  assert.equal(st.tam, 6, 'eski geçerli sayı korunur, bozuk alan sıfırlanır');
  assert.equal(st.girisN, 1);
  assert.ok(Number.isFinite(st.netUsd));
});

test('R311 bulgu 10/13: taker cevabı kayboldu, kullanıcı pozisyonu elle kapattı → kurtarma hayalet lot/stop açmaz', async () => {
  const f = fixture({ maker: 'partial', taker: 'lost', limit: true });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.reason, 'SPARTACUS_COMMANDER_ENTRY_PENDING');
  const pend = sp.status().commanderPending[0];
  assert.equal(pend.maker.state, 'DONE', 'Office bekleyen kaydın maker durumunu görür');
  assert.match(pend.maker.clientOrderId, /^SPK/);
  f.setPos(0); f.resolve();
  const re = createSpartacus(f.opts);
  const rr = await re.manageTick();
  assert.equal(f.stops.length, 0, 'pozisyon yokken stop konmadı');
  assert.equal(re.status().open.length, 0, 'hayalet lot yok');
  assert.equal(re.status().commanderPending.length, 0);
});

test('R311 bulgu 13: bekleyen maker emri Office durumunda MAKER aşaması olarak görünür', async () => {
  const f = fixture({ maker: 'unknown' });
  const sp = createSpartacus(f.opts);
  await f.open(sp);
  const pend = sp.status().commanderPending[0];
  assert.equal(pend.phase, 'MAKER');
  assert.match(pend.maker.clientOrderId, /^SPK/);
});

test('R311 bulgu 12: en küçük emir payı %5 üstüyse maker denenmez (lot küçülmesin)', async () => {
  const f = fixture({ maker: 'full', cfg: {} });
  f.opts.transport._orig = f.opts.transport._fetchJson;
  f.opts.transport._fetchJson = async (m, ep, o) => ep === '/fapi/v1/exchangeInfo'
    ? { symbols: [{ symbol: 'SOLUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '100' }] }] }
    : f.opts.transport._orig(m, ep, o);
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(posts(f).length, 1);
  assert.equal(posts(f)[0].params.timeInForce, undefined, 'doğrudan taker');
  assert.equal((sp.status().spartacus?.makerGiris || sp.status().makerGiris).atlandi, 1);
});

test('R311 bulgu 8: kâğıt borsada iptalden önce fiyat geçtiyse emir dolar (-2011); marj yetmezse emir anında -2019', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r311-paper2-'));
  writeTradingMode(root, { mode: 'TEST' });
  let px = { bid: 99.99, ask: 100.01 };
  const paper = new PaperExchange({ root, autoTick: false, priceOf: async () => px });
  const tr = new BinanceLiveTransport({ registry: { consume() {} }, fetchImpl: async () => { throw new Error('gerçek ağ yok'); } }).attachPaper(paper);
  const post = q => tr._fetchJson('POST', '/fapi/v1/order', { signed: true, params: q });
  const base = { symbol: 'SOLUSDT', type: 'LIMIT', timeInForce: 'GTX', side: 'BUY', quantity: '1' };
  await post({ ...base, price: '100', newClientOrderId: 'SPKa' });
  px = { bid: 99.97, ask: 99.99 };
  await assert.rejects(tr._fetchJson('DELETE', '/fapi/v1/order', { signed: true, params: { symbol: 'SOLUSDT', origClientOrderId: 'SPKa' } }), e => Number(e?.body?.code) === -2011);
  assert.equal((await tr._fetchJson('GET', '/fapi/v1/order', { signed: true, params: { symbol: 'SOLUSDT', origClientOrderId: 'SPKa' } })).status, 'FILLED');
  await assert.rejects(post({ ...base, quantity: '1000000', price: '99.9', newClientOrderId: 'SPKb' }), e => Number(e?.body?.code) === -2019);
});

test('R311 bulgu 5/15: anahtarlar Office ve çekirdekten kapanır, GELECEK kapatma hemen geçerli', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r311-anahtar-'));
  writeConfig(root, { commanderScan: true });
  const sp = createSpartacus({ root, dataDir: path.join(root, 'data'), autoTimers: false });
  assert.equal(sp._test.gelecekTerfi().terfi, true);
  sp.setConfig({ gelecekCanli: false, makerGiris: false });
  assert.equal(sp._test.gelecekTerfi().terfi, false, '60 sn önbellek beklenmez');
  assert.equal(sp.status().makerGiris.acik, false);
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.ok(server.includes("'liveLossLimitUsd','makerGiris','gelecekCanli','kovalamaFreni','roiAvci','top6Model','top6ModelMarj'")); // R2544.320 TOP6 / R2544.313 fren / R2544.316 ROI AVCI anahtarı da
  const os2 = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'office-server.js'), 'utf8');
  assert.ok(os2.includes("'committeeEnabled', 'makerGiris', 'gelecekCanli', 'kovalamaFreni', 'roiAvci', 'top6Model'")); // R2544.313 / R2544.316 / R2544.325
  const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.ok(html.includes("wire('spBtnMaker',()=>spSave({makerGiris:cfg.makerGiris===false}))"));
  assert.ok(html.includes("wire('spBtnGelecek',()=>spSave({gelecekCanli:cfg.gelecekCanli===false}))"));
});

// ---- R2544.312: ikinci gözden geçirme + canlıda görülen sinyal kaybı ----
const st312 = sp => sp.status().spartacus?.makerGiris || sp.status().makerGiris;

test('R312 bulgu 1: maker kısmi + taker 4xx reddi (-4131, -2010, -1021, 429/-1003) → dolan kısım stopsuz beklemez, lot hemen stoplu', async () => {
  for (const [http, code] of [[400, -4131], [400, -2010], [400, -1021], [429, -1003]]) {
    const f = fixture({ maker: 'partial', takerErr: Object.assign(new Error('BINANCE_HTTP_' + http), { status: http, requestSent: true, body: { code } }) });
    const sp = createSpartacus(f.opts);
    const r = await f.open(sp);
    assert.equal(r.ok, true, code + ' ' + JSON.stringify(r));
    assert.equal(f.stops.length, 1, code + ': stop aynı çağrıda kondu');
    assert.equal(f.stops[0].quantity, 1, code + ': stop dolan maker miktarına');
    assert.equal(f.lotRow().makerGiris.tek, true);
    assert.equal(sp.status().commanderPending.length, 0);
  }
});

test('R312: yalnız taker 4xx reddi kesin red (bekleyen kayıt kalmaz); 5xx belirsiz kalır', async () => {
  const f = fixture({ maker: 'none', takerErr: Object.assign(new Error('BINANCE_HTTP_400'), { status: 400, requestSent: true, body: { code: -2010 } }) });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.reason, 'SPARTACUS_ENTRY_REJECTED');
  assert.equal(sp.status().commanderPending.length, 0);
  assert.equal(f.stops.length, 0);
  const g = fixture({ maker: 'none', takerErr: Object.assign(new Error('BINANCE_HTTP_503'), { status: 503, requestSent: true }) });
  const sg = createSpartacus(g.opts);
  const rg = await g.open(sg);
  assert.equal(rg.reason, 'SPARTACUS_COMMANDER_ENTRY_PENDING', '5xx: emir oluşmuş olabilir, kurtarmaya kalır');
});

test('R312 tur-3 bulgu 1: yalnız-maker lotun stop onayı kayboldu, kullanıcı elle kapattı → işlem deftere girer, borsadaki stop iptal edilir (yetim stop yok)', async () => {
  const f = fixture({ maker: 'full', stopAckLost: true });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.reason, 'SPARTACUS_COMMANDER_STOP_PENDING', JSON.stringify(r));
  f.setPos(0); f.resolve();
  const re = createSpartacus(f.opts);
  for (let i = 0; i < 6 && (re.status().commanderPending.length || re.status().open.length); i++) { await re.manageTick(); f.advance(5000); }
  assert.equal(re.status().commanderPending.length, 0, 'kurtarma takılmadı');
  assert.equal(re.status().open.length, 0, 'lot dış kapanışla kapandı');
  assert.ok(f.stopCancels() >= 1, 'borsadaki stop iptal edildi');
});

test('R312 (birleşik, R311 öncesi davranış): maker kısmi + taker, stop onayı kayboldu, kullanıcı kapattı → lot yok, kayıt kapanır', async () => {
  const f = fixture({ maker: 'partial', stopAckLost: true });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.reason, 'SPARTACUS_COMMANDER_STOP_PENDING', JSON.stringify(r));
  f.setPos(0); f.resolve();
  const re = createSpartacus(f.opts);
  await re.manageTick();
  assert.equal(re.status().open.length, 0);
  assert.equal(re.status().commanderPending.length, 0);
});

test('R312 bulgu 2 (karşı sınama): stop onayı kayboldu ama pozisyon duruyor → lot stoplu açılır', async () => {
  const f = fixture({ maker: 'full', stopAckLost: true });
  const sp = createSpartacus(f.opts);
  await f.open(sp);
  f.resolve();
  const re = createSpartacus(f.opts);
  await re.manageTick();
  assert.equal(re.status().open.length, 1, 'pozisyon varken lot korunur');
  assert.equal(re.status().commanderPending.length, 0);
});

test('R312 canlı bulgu: sinyal mumunun kapanmasına kalan süre yetmezse (varsayılan gecikmede < 2,7 sn) maker denenmez, taker hemen girer (sinyal kaybolmaz)', async () => {
  const f = fixture({ maker: 'none' });
  f.advance(600000 - 1800); // sinyal mumu 10:30'da kapanır; şimdi 10:29:58,2
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  const p = posts(f);
  assert.equal(p.length, 1);
  assert.equal(p[0].params.type, 'MARKET');
  assert.equal(st312(sp).atlandi, 1);
  assert.equal(st312(sp).deneme, 0);
});

test('R312 canlı bulgu: mum kapanışına 3 sn kala bekleme kısalır, taker mum kapanmadan girer', async () => {
  const f = fixture({ maker: 'none' });
  f.advance(600000 - 3000); // şimdi 10:29:57
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  const del = f.calls.find(c => c.method === 'DELETE');
  assert.ok(del && del.at - 597000 <= 1800, 'iptal kısaltılmış sürede: ' + (del && del.at - 597000));
  const p = posts(f);
  assert.equal(p.length, 2);
  assert.ok(p[1].at < 600000, 'taker mum kapanmadan: ' + (p[1].at - 597000));
});

test('R312 bulgu 3: borsa yavaşken iptal döngüsü süre sınırını aşmaz; netleşmezse taker gitmez', async () => {
  const f = fixture({ maker: 'unknown' });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.reason, 'SPARTACUS_MAKER_STATE_UNKNOWN');
  assert.equal(posts(f).length, 1, 'taker yok');
  const iptal = f.calls.filter(c => c.method === 'DELETE');
  assert.ok(iptal.length >= 1 && iptal.length <= 3);
});

test('R312 bulgu 4: yavaş red (istek 1,2 sn sonra gönderilemedi) → taze defter + kayma kapısı, kaçan fiyat kovalanmaz', async () => {
  const f = fixture({ maker: 'none', makerPostDelayMs: 1200, makerPostErr: Object.assign(new Error('oran sınırı'), { requestSent: false }), freshBook: { bid: 100.6, ask: 100.62, bq: 100, aq: 100 } });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.reason, 'SPARTACUS_PRICE_DRIFT_STALE', JSON.stringify(r));
  assert.equal(posts(f).length, 1, 'yalnız GTX denemesi; taker gitmedi');
  assert.equal(st312(sp).red, 1);
});

test('R312 bulgu 7: makerGiris anahtarını değiştirmek uçuştaki girişi POLICY_CHANGED ile düşürmez', async () => {
  const f = fixture({ maker: 'full' });
  writeConfig(f.root, { makerGiris: false });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  const p = posts(f);
  assert.equal(p.length, 1);
  assert.equal(p[0].params.type, 'MARKET', 'anahtar kapalı → doğrudan taker');
});

test('R312 tur-3 bulgu 2: gerçek gecikmede (istek 250–400 ms, defter 300–600 ms) mum sonuna 2–6 sn kala gelen sinyal kaybolmaz', async () => {
  const kayip = [];
  for (const [rttMs, bookMs] of [[250, 600], [400, 300], [400, 600]]) {
    for (let kalan = 2000; kalan <= 6000; kalan += 250) {
      const f = fixture({ maker: 'none', rttMs, bookMs, freshBook: { bid: 99.99, ask: 100.01, bq: 100, aq: 100 } });
      f.advance(600000 - kalan);
      const sp = createSpartacus(f.opts);
      const r = await f.open(sp);
      const tk = posts(f).find(c => c.params.timeInForce !== 'GTX');
      if (!r.ok || !tk || tk.at + rttMs / 2 >= 600000) kayip.push({ rttMs, bookMs, kalan, r: r.reason || r.ok, tk: tk && tk.at - 600000 });
    }
  }
  assert.deepEqual(kayip, [], 'kaybolan sinyal: ' + JSON.stringify(kayip.slice(0, 5)));
});

test('R312 tur-3 bulgu 3: yavaş borsada iptal döngüsü sınırı iptalin başladığı andan sayılır; netleşmezse taker gitmez', async () => {
  const f = fixture({ maker: 'unknown', rttMs: 1000, makerPostDelayMs: 5000 }); // GTX isteği oran sınırında 5 sn bekledi
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.reason, 'SPARTACUS_MAKER_STATE_UNKNOWN');
  assert.equal(posts(f).length, 1, 'taker yok');
  assert.equal(f.calls.filter(c => c.method === 'DELETE').length, 2, 'ilk iptal + sınır dolmadan ikinci iptal; üçüncüsü sınırı aşacağı için yok');
});
for(const missing of [true,false])test('R349 maker + taker price missing: full protection then exact review '+missing,async()=>{
 const f=fixture({maker:'partial'}),tr=f.opts.transport,orig=tr._fetchJson.bind(tr);
 let stops=0;const queried=[];
 tr._fetchJson=async(method,path,opt)=>{
   if(path==='/fapi/v1/userTrades'&&opt.params.orderId){
     stops=f.stops.length;const id=String(opt.params.orderId);queried.push(id);
     if(missing)return [];
     return [{orderId:id,symbol:opt.params.symbol,id:5,side:'BUY',qty:id==='901'?1:.999,price:id==='901'?99.97:100.02}];
   }
   const x=await orig(method,path,opt);
   if(path==='/fapi/v1/order'&&x?.executedQty>0)return {...x,avgPrice:'0',cumQuote:'0'};
   return x;
 };
 const sp=createSpartacus(f.opts);await f.open(sp);
 assert.equal(stops,1);assert.equal(f.stops[0].quantity,1.999);
 const l=f.lotRow();assert.equal(l.entryBasisVerified,!missing);
 if(!missing){assert.deepEqual(queried.sort(),['901','902']);assert.ok(Math.abs(l.entryPrice-(99.97+100.02*.999)/1.999)<1e-9)}
 else{assert.equal(sp.status().open[0].pnlR,null);assert.ok(l.pendingBasis349)}
});
