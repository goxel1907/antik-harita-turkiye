'use strict';
// R2544.317 TAM MARJ. Sahte borsa: yalnız uydurma anahtarlar, gerçek ağ yok.
// Kural (sabit kural 1): marj küçülmez. Giriş (maker + IOC tavanı) planlanan miktarın tamamını doldurmazsa eksik kısım hemen MARKET ile tamamlanır.
// Fiyat P0'dan stop mesafesinin %25'inden fazla kaçtıysa beklenir (kovalama yok); stop yeni toplam miktarla yeniden konur; konamazsa eklenen geri kapatılır.
// 15.12 LUMIA: plan 12.033,6 adet, dolan 4.272,9 (%35,5) → +0,36 $.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig } = require('../spartacus');

function fixture({ side = 'LONG', iocOran = 0.35, onIoc = null, marketHata = 0, stopHata = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r317-tam-marj-'));
  const dataDir = path.join(root, 'data');
  const at = Date.parse('2026-12-15T18:35:00+03:00');
  const policy = writeConfig(root, { commanderScan: true, test: true, live: true, marginQuote: 20, leverage: 10, entryMode: 'MARKET' });
  const L = side === 'LONG', S = L ? 1 : -1;
  const cand = { sym: 'SOLUSDT', side, setup: 'JEV_COMMANDER_15M', px: 100, stopPct: 0.01, targetPct: 0.02, closedAt: at - 300001 };
  const cur = { bid: 99.99, ask: 100.01, bq: 100, aq: 100 };
  let offset = 0, pos = 0, mk = null, seq = 0, mHata = marketHata;
  const calls = [], stops = [], iptal = [], done = new Map();
  const book = () => ({ ...cur });
  const opts = {
    root, dataDir, clock: () => at + offset, autoTimers: false, armed: () => true,
    fetchBook: async () => book(), streamSnapshotOf: () => ({ symbol: cand.sym, ...book(), ageMs: 0 }), testMode: () => false,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    bekle: ms => new Promise(r => setImmediate(() => { offset += ms; r(); })),
    transport: {
      async _fetchJson(method, endpoint, { params = {}, validateSizing } = {}) {
        calls.push({ method, endpoint, params: { ...params }, at: offset });
        if (validateSizing) assert.equal(validateSizing().ok, true);
        if (endpoint === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: cand.sym, filters: [
          { filterType: 'LOT_SIZE', stepSize: '0.001', minQty: '0.001' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (endpoint === '/fapi/v1/leverage') return { leverage: 10 };
        if (endpoint === '/fapi/v1/order' && method === 'POST') {
          if (params.timeInForce === 'GTX') { // maker dolmaz (iptal edilir)
            mk = { symbol: cand.sym, clientOrderId: params.newClientOrderId, orderId: 901, status: 'NEW', executedQty: '0', avgPrice: '0', price: params.price, qty: Number(params.quantity) };
            return { ...mk };
          }
          const id = 902 + seq++, fiyat = L ? cur.ask : cur.bid;
          let q = Number(params.quantity), status = 'FILLED';
          if (params.timeInForce === 'IOC') {
            if (L ? fiyat > Number(params.price) : fiyat < Number(params.price)) q = 0;
            else if (iocOran < 1) q = Math.floor(q * iocOran * 1000) / 1000;
            status = q > 0 && q < Number(params.quantity) ? 'EXPIRED' : (q > 0 ? 'FILLED' : 'EXPIRED');
            if (onIoc) onIoc(cur);
          }
          if (/^SPT/.test(params.newClientOrderId || '') && mHata > 0) { // emir borsada doldu ama cevap kayboldu (ağ hatası, kesin red değil)
            mHata--; pos += S * q;
            done.set(params.newClientOrderId, { symbol: cand.sym, clientOrderId: params.newClientOrderId, orderId: id, status: 'FILLED', executedQty: String(q), avgPrice: String(fiyat) });
            throw Object.assign(new Error('zaman aşımı'), { requestSent: true });
          }
          if (params.reduceOnly === 'true') pos -= S * q; else pos += S * q;
          const row = { symbol: cand.sym, clientOrderId: params.newClientOrderId, orderId: id, status, executedQty: String(q), avgPrice: q > 0 ? String(fiyat) : '0' };
          done.set(params.newClientOrderId, row);
          return { ...row };
        }
        if (endpoint === '/fapi/v1/order' && method === 'GET') {
          if (/^SPK/.test(params.origClientOrderId || '')) { if (!mk) throw Object.assign(new Error('yok'), { body: { code: -2013 } }); return { ...mk }; }
          if (done.has(params.origClientOrderId)) return { ...done.get(params.origClientOrderId) };
          throw Object.assign(new Error('yok'), { status: 400, body: { code: -2013 } });
        }
        if (endpoint === '/fapi/v1/order' && method === 'DELETE') {
          if (!mk || mk.status !== 'NEW') throw Object.assign(new Error('bilinmeyen'), { body: { code: -2011 } });
          mk.status = 'CANCELED'; return { ...mk };
        }
        if (endpoint === '/fapi/v1/algoOrder' && method === 'GET') {
          if (!stops.length) throw Object.assign(new Error('yok'), { body: { code: -2013 } });
          const s = stops[stops.length - 1];
          return { symbol: cand.sym, clientAlgoId: s?.clientAlgoId, algoId: s.algoId, algoStatus: 'NEW', side: L ? 'SELL' : 'BUY', positionSide: 'BOTH', orderType: 'STOP_MARKET', quantity: String(s?.quantity), triggerPrice: String(s?.triggerPrice), reduceOnly: true };
        }
        if (endpoint === '/fapi/v3/positionRisk') return pos ? [{ symbol: cand.sym, positionSide: 'BOTH', positionAmt: String(Number(pos.toPrecision(12))) }] : [];
        return {};
      },
      async cancelAlgoOrder(a) { iptal.push(a.algoId); return { ok: true }; },
      async placeRunnerStop(stop) {
        if (stopHata && /t\d+$/.test(stop.clientAlgoId || '')) return { ok: false, reason: 'UYDURMA_RED' };
        const algoId = 71 + stops.length; stops.push({ ...stop, algoId }); return { ok: true, algoId };
      }
    }
  };
  const permit = { mode: 'LIVE', policy };
  const open = sp => sp.openLot({ cand: { ...cand }, book: book(), signalClosedAt: cand.closedAt, entryStyle: 'MARKET_NOW', leverageWant: 10, commanderPermit: permit });
  return { opts, open, calls, stops, iptal, cur, advance: ms => { offset += ms; }, pos: () => Number(pos.toFixed(9)), setPos: v => { pos = v; } };
}
const piyasa = f => f.calls.filter(c => c.method === 'POST' && c.endpoint === '/fapi/v1/order' && /^SPT/.test(c.params.newClientOrderId || ''));
const lotOf = sp => sp._test.lotlar()[0];

test('R317 IOC %35 doldu: eksik kısım hemen MARKET ile tamamlanır, stop toplam miktarla yeniden konur, eski stop iptal', async () => {
  const f = fixture();
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  const lot = lotOf(sp);
  assert.equal(lot.planQty, 1.999, 'plan = 20 $ × 10x / 100,01');
  const m = piyasa(f);
  assert.equal(m.length, 1, 'bir tamamlama emri');
  assert.equal(m[0].params.type, 'MARKET');
  assert.equal(m[0].params.quantity, '1.3', 'eksik = 1,999 − 0,699');
  assert.equal(m[0].params.reduceOnly, undefined, 'tamamlama pozisyonu büyütür (reduceOnly yok)');
  assert.equal(lot.qty, 1.999);
  assert.equal(lot.origQty, 1.999, 'risk/kısmi kâr hesabı tam miktardan');
  assert.equal(f.pos(), 1.999);
  const son = f.stops[f.stops.length - 1];
  assert.equal(son.quantity, 1.999, 'stop tam miktarı korur');
  assert.equal(son.triggerPrice, f.stops[0].triggerPrice, 'stop fiyatı değişmez');
  assert.deepEqual(f.iptal, [f.stops[0].algoId], 'eski (küçük) stop iptal edildi');
  assert.equal(lot.stopAlgoId, son.algoId);
  assert.equal(lot.tamMarj.oran, 1);
  assert.equal(lot.tamMarj.bitti, true);
  assert.equal(lot.tamMarj.neden, 'TAMAM');
  assert.equal(lot.tamMarj.ilkOran, r4(0.699 / 1.999));
  assert.ok(lot.entryOrderIds.length >= 2, 'tamamlama emrinin komisyonu kapanışta sayılır: ' + JSON.stringify(lot.entryOrderIds));
  assert.equal(lot.stopMoves, 0, 'stop taşıma sayacı (kâr koruma aşaması) değişmez');
});

test('R317 fiyat P0dan 0,25R fazla kaçtı: kovalamaz, bekler; fiyat dönünce yönetim tikinde tamamlar', async () => {
  const f = fixture({ onIoc: c => { c.bid = 100.39; c.ask = 100.41; } }); // ≈0,40R kaçtı (R ≈ 1,0)
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  const lot = lotOf(sp);
  assert.equal(piyasa(f).length, 0, 'kovalama yok');
  assert.equal(lot.qty, 0.699);
  assert.ok(lot.tamMarj.bekliyor && lot.tamMarj.bekliyor.kovR > 0.25, JSON.stringify(lot.tamMarj));
  assert.equal(sp._test.tamMarjGerekli(lot), true, 'pencere içinde yeniden denenir');
  f.cur.bid = 100.0; f.cur.ask = 100.02; f.advance(4000);
  const t = await sp._test.tamMarjTamamla(lot, 'YONETIM');
  assert.equal(t.ok, true, JSON.stringify(t));
  assert.equal(lot.qty, 1.999);
  assert.equal(piyasa(f).length, 1);
});

test('R317 kâr koruma başladıysa (stop taşındı) ya da 5 dk geçtiyse lot büyütülmez', async () => {
  const f = fixture({ onIoc: c => { c.bid = 100.39; c.ask = 100.41; } });
  const sp = createSpartacus(f.opts);
  await f.open(sp);
  const lot = lotOf(sp);
  lot.stopMoves = 1;
  assert.equal(sp._test.tamMarjGerekli(lot), false, 'stop taşındı');
  lot.stopMoves = 0; f.advance(301000);
  assert.equal(sp._test.tamMarjGerekli(lot), false, '5 dk penceresi doldu');
});

test('R317 tamamlamada stop konamazsa eklenen miktar hemen geri kapatılır (stopsuz miktar kalmaz)', async () => {
  const f = fixture({ stopHata: true });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  const lot = lotOf(sp);
  const geri = f.calls.filter(c => c.method === 'POST' && /^SPU/.test(c.params.newClientOrderId || ''));
  assert.equal(geri.length, 1, 'geri alma emri');
  assert.equal(geri[0].params.reduceOnly, 'true');
  assert.equal(geri[0].params.quantity, '1.3');
  assert.equal(f.pos(), 0.699, 'pozisyon eski stop miktarına döndü');
  assert.equal(lot.qty, 0.699);
  assert.equal(lot.tamMarj.neden, 'STOP_KONAMADI_GERI_ALINDI');
  assert.equal(sp._test.tamMarjGerekli(lot), false, 'yeniden denenmez');
});

test('R317 cevap kayboldu: aynı kimlikle sorgulanır, emir ikinci kez gönderilmez', async () => {
  const f = fixture({ marketHata: 1 });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  const lot = lotOf(sp);
  assert.equal(piyasa(f).length, 1);
  assert.ok(lot.tamMarj.bekleyenCid, 'kurtarma kimliği lotta');
  assert.equal(lot.qty, 0.699, 'dolum doğrulanmadan lot büyümez');
  f.advance(3000);
  const t = await sp._test.tamMarjTamamla(lot, 'YONETIM');
  assert.equal(t.ok, true, JSON.stringify(t));
  assert.equal(piyasa(f).length, 1, 'yeniden gönderim yok');
  assert.equal(lot.qty, 1.999);
  assert.equal(f.pos(), 1.999);
  assert.equal(lot.tamMarj.bekleyenCid, null);
});

test('R317 tam dolan girişte tamamlama emri gönderilmez', async () => {
  const f = fixture({ iocOran: 1 });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(piyasa(f).length, 0);
  assert.equal(lotOf(sp).qty, 1.999);
  assert.equal(sp._test.tamMarjGerekli(lotOf(sp)), false);
});

function r4(v) { return Number(Number(v).toFixed(4)); }

test('R317 SHORT: IOC kısmi dolumda eksik kısım SELL MARKET ile tamamlanır, stop toplam miktarla yukarıda kalır', async () => {
  const f = fixture({ side: 'SHORT' });
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  const lot = lotOf(sp);
  const m = piyasa(f);
  assert.equal(m.length, 1);
  assert.equal(m[0].params.side, 'SELL');
  assert.equal(lot.qty, lot.planQty);
  assert.equal(f.pos(), -lot.planQty);
  const son = f.stops[f.stops.length - 1];
  assert.equal(son.quantity, lot.planQty);
  assert.ok(son.triggerPrice > lot.entryPrice, 'SHORT stopu girişin üstünde');
});

test('R317 stop az önce çalıştı (borsada pozisyon lottan farklı): tamamlama emri gönderilmez, stopsuz pozisyon açılmaz', async () => {
  const f = fixture({ onIoc: c => { c.bid = 100.39; c.ask = 100.41; } }); // önce kovalama sınırı → bekler
  const sp = createSpartacus(f.opts);
  await f.open(sp);
  const lot = lotOf(sp);
  assert.equal(piyasa(f).length, 0);
  f.setPos(0); // borsadaki stop tetiklendi, bot henüz fark etmedi
  f.cur.bid = 100.0; f.cur.ask = 100.02; f.advance(4000);
  const t = await sp._test.tamMarjTamamla(lot, 'YONETIM');
  assert.equal(t.reason, 'TAM_MARJ_POZISYON_UYUSMUYOR');
  assert.equal(piyasa(f).length, 0, 'emir yok');
  assert.equal(f.pos(), 0);
  assert.equal(sp._test.tamMarjGerekli(lot), false);
});
test('R349 SHORT: missing SPT execution price reads trades only after the full stop exists',async()=>{
 const f=fixture({side:'SHORT'}),tr=f.opts.transport,orig=tr._fetchJson.bind(tr);
 let fill=null,nStops=0;
 tr._fetchJson=async(method,path,opt)=>{
   if(path==='/fapi/v1/userTrades'&&fill&&String(opt.params.orderId)===String(fill.orderId)){nStops=f.stops.length;return [fill]}
   const x=await orig(method,path,opt);
   if(path==='/fapi/v1/order'&&method==='POST'&&/^SPT/.test(opt.params.newClientOrderId)){
     fill={orderId:x.orderId,symbol:x.symbol,id:99,side:'SELL',qty:x.executedQty,price:'99.98'};
     return {...x,avgPrice:'0'};
   }
   return x;
 };
 const sp=createSpartacus(f.opts);assert.ok((await f.open(sp)).ok);
 const l=lotOf(sp);assert.ok(nStops>=2,'trade query after protection');
 assert.equal(l.entryBasisVerified,true);assert.equal(l.basis349.source,'ORDER_TRADES');
 assert.ok(Math.abs(l.entryPrice-(99.99*(l.qty-fill.qty)+fill.qty*99.98)/l.qty)<1e-9);
});
