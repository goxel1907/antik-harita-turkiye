'use strict';
// R2544.313 KOVALAMA FRENİ. Sahte borsa: yalnız uydurma anahtarlar, gerçek ağ yok.
// Kural: komutan girişinde taker kalanı P0'ın (openLot defterindeki taker fiyatı) kötü tarafına dolmaz (IOC tavanı = P0).
// Hiç dolmazsa sinyal komutanı bekletmeden fren listesine yazılır; fiyat P0'a dönerse aynı onayla girilir.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig } = require('../spartacus');

function fixture({ maker = 'none', side = 'LONG', cfg = {}, onGtx = null, klines = [] } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r313-fren-'));
  const dataDir = path.join(root, 'data');
  const at = Date.parse('2026-12-15T10:20:00+03:00');
  const policy = writeConfig(root, { commanderScan: true, test: true, live: true, marginQuote: 20, leverage: 10, entryMode: 'MARKET', ...cfg });
  const L = side === 'LONG', S = L ? 1 : -1;
  const cand = { sym: 'SOLUSDT', side, setup: 'JEV_COMMANDER_15M', px: 100, stopPct: 0.01, targetPct: 0.02, closedAt: at - 300001 };
  const cur = { bid: 99.99, ask: 100.01, bq: 100, aq: 100 };
  let offset = 0, pos = 0, mk = null, tkSeq = 0;
  const calls = [], stops = [], tkDone = new Map();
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
        if (endpoint === '/fapi/v1/klines') return klines;
        if (endpoint === '/fapi/v1/order' && method === 'POST') {
          if (params.timeInForce === 'GTX') {
            mk = { symbol: cand.sym, clientOrderId: params.newClientOrderId, orderId: 901, status: 'NEW', executedQty: '0', avgPrice: '0', price: params.price, qty: Number(params.quantity) };
            if (onGtx) onGtx(cur);
            return { ...mk };
          }
          const q = Number(params.quantity), id = 902 + tkSeq++;
          const fiyat = L ? cur.ask : cur.bid;
          if (params.timeInForce === 'IOC' && (L ? fiyat > Number(params.price) : fiyat < Number(params.price))) {
            return { symbol: cand.sym, clientOrderId: params.newClientOrderId, orderId: id, status: 'EXPIRED', executedQty: '0', avgPrice: '0' };
          }
          pos += S * q;
          const row = { symbol: cand.sym, clientOrderId: params.newClientOrderId, orderId: id, status: 'FILLED', executedQty: String(q), avgPrice: String(fiyat) };
          tkDone.set(params.newClientOrderId, row);
          return { ...row };
        }
        if (endpoint === '/fapi/v1/order' && method === 'GET') {
          if (/^SPK/.test(params.origClientOrderId || '')) {
            if (!mk) throw Object.assign(new Error('yok'), { body: { code: -2013 } });
            if (mk.status === 'NEW' && maker === 'full') { mk.status = 'FILLED'; mk.executedQty = String(mk.qty); mk.avgPrice = mk.price; pos += S * mk.qty; }
            if (mk.status === 'NEW' && maker === 'partial') { mk.status = 'PARTIALLY_FILLED'; mk.executedQty = '1'; mk.avgPrice = mk.price; pos += S * 1; }
            return { ...mk };
          }
          if (tkDone.has(params.origClientOrderId)) return { ...tkDone.get(params.origClientOrderId) };
          throw Object.assign(new Error('yok'), { body: { code: -2013 } });
        }
        if (endpoint === '/fapi/v1/order' && method === 'DELETE') {
          if (!mk || !['NEW', 'PARTIALLY_FILLED'].includes(mk.status)) throw Object.assign(new Error('bilinmeyen'), { body: { code: -2011 } });
          mk.status = 'CANCELED'; return { ...mk };
        }
        if (endpoint === '/fapi/v1/algoOrder' && method === 'GET') {
          if (!stops.length) throw Object.assign(new Error('yok'), { body: { code: -2013 } });
          const s = stops[stops.length - 1];
          return { symbol: cand.sym, clientAlgoId: s?.clientAlgoId, algoId: 71, algoStatus: 'NEW', side: L ? 'SELL' : 'BUY', positionSide: 'BOTH', orderType: 'STOP_MARKET', quantity: String(s?.quantity), triggerPrice: String(s?.triggerPrice), reduceOnly: true };
        }
        if (endpoint === '/fapi/v3/positionRisk') return pos ? [{ symbol: cand.sym, positionSide: 'BOTH', positionAmt: String(Number(pos.toPrecision(12))) }] : [];
        return {};
      },
      async cancelAlgoOrder() { return { ok: true }; },
      async placeRunnerStop(stop) { stops.push({ ...stop }); return { ok: true, algoId: 71 }; }
    }
  };
  const permit = { mode: 'LIVE', policy };
  const uRow = {};
  const giris = (sp,extra={}) => sp._test.executeApprovedEntry({ sym: cand.sym, uRow, cand: { ...cand }, signalClosedAt: cand.closedAt, jev: null, evInfo: null, gx: null, micro: null, liq: null, deriv: null, comm: null, entryStyle: 'MARKET_NOW', levWant: 10, commanderPermit: { ...permit,...extra } });
  const open = sp => sp.openLot({ cand: { ...cand }, book: book(), signalClosedAt: cand.closedAt, entryStyle: 'MARKET_NOW', leverageWant: 10, commanderPermit: permit });
  const lotRows = () => { const f = path.join(dataDir, 'spartacus', 'spartacus-open.json'); if (!fs.existsSync(f)) return []; const j = JSON.parse(fs.readFileSync(f, 'utf8')); return (Array.isArray(j) ? j : (j.lots || Object.values(j))).filter(r => r && r.sym === cand.sym); };
  return { cand, opts, giris, open, calls, stops, cur, uRow, root, lotRows, advance: ms => { offset += ms; }, elapsed: () => offset, pos: () => pos, at };
}
const posts = f => f.calls.filter(c => c.method === 'POST' && c.endpoint === '/fapi/v1/order');
const takers = f => posts(f).filter(c => c.params.timeInForce !== 'GTX');
const durum = sp => sp.status().kovalamaFreni || sp.status().spartacus?.kovalamaFreni;

test('R313 fiyat kaçmadı: taker kalanı IOC LIMIT, tavan = P0 (sinyal anındaki ask); lot açılır, fren etiketi oran 1', async () => {
  const f = fixture();
  const sp = createSpartacus(f.opts);
  const r = await f.open(sp);
  assert.equal(r.ok, true, JSON.stringify(r));
  const t = takers(f);
  assert.equal(t.length, 1);
  assert.equal(t[0].params.type, 'LIMIT');
  assert.equal(t[0].params.timeInForce, 'IOC');
  assert.equal(t[0].params.price, '100.01', 'tavan = P0 = openLot defterindeki ask');
  assert.match(t[0].params.newClientOrderId, /^SPL/);
  const lot = f.lotRows()[0];
  assert.equal(lot.kovalamaFreni.oran, 1);
  assert.equal(lot.kovalamaFreni.p0, 100.01);
  assert.equal(lot.kovalamaFreni.bekledi, null);
  const d = durum(sp);
  assert.equal(d.acik, true);
  assert.equal(d.tavan, 1);
  assert.equal(d.kayit, 0);
});

test('R313 fiyat maker beklerken kaçtı: P0 üstüne dolum YOK, komutan bekletilmez, sinyal fren listesine yazılır', async () => {
  const f = fixture({ onGtx: c => { c.bid = 100.02; c.ask = 100.04; } }); // 3 bps kaçtı (kayma kapısı 25 bps'nin içinde)
  const sp = createSpartacus(f.opts);
  await f.giris(sp);
  const t = takers(f);
  assert.equal(t.length, 1, 'IOC bir kez gönderildi');
  assert.equal(t[0].params.price, '100.01');
  assert.equal(f.pos(), 0, 'pozisyon yok: kovalanmadı');
  assert.equal(f.lotRows().length, 0);
  assert.ok(f.elapsed() < 5000, 'komutan en çok maker beklemesi kadar meşgul kaldı: ' + f.elapsed());
  const d = durum(sp);
  assert.equal(d.kayit, 1);
  assert.equal(d.bekleyen.length, 1);
  assert.equal(d.bekleyen[0].p0, 100.01);
  assert.ok(d.bekleyen[0].kalanSn > 0 && d.bekleyen[0].kalanSn <= 300);
  assert.equal(f.uRow.skipReason, 'KOVALAMA_FRENI_BEKLIYOR');
  assert.equal(sp.status().commanderPending.length, 0);
});

test('R313 fiyat P0a döndü: fren tiki aynı onayla girer, lot "bekledi" etiketi taşır, bekleyen boşalır', async () => {
  const f = fixture({ onGtx: c => { if (c.ask === 100.01) { c.bid = 100.02; c.ask = 100.04; } } });
  const sp = createSpartacus(f.opts);
  await f.giris(sp);
  assert.equal(durum(sp).bekleyen.length, 1);
  f.advance(20000);
  await sp._test.frenTick();
  assert.equal(f.lotRows().length, 0, 'fiyat dönmedi: giriş yok');
  f.cur.ask = 100.0; f.cur.bid = 99.98; // P0'ın altına indi (onGtx yalnız ask 100.01 iken fiyatı kaçırır; yeni denemede kaçırmaz)
  await sp._test.frenTick();
  const lot = f.lotRows()[0];
  assert.ok(lot, 'lot açıldı');
  assert.ok(lot.kovalamaFreni.bekledi, 'bekledi etiketi');
  assert.equal(lot.kovalamaFreni.bekledi.ilkP0, 100.01);
  assert.ok(lot.kovalamaFreni.bekledi.beklemeSn >= 20);
  assert.ok(lot.entryPrice <= 100.01, 'giriş P0 ya da daha iyi: ' + lot.entryPrice);
  const d = durum(sp);
  assert.equal(d.dolan, 1);
  assert.equal(d.bekleyen.length, 0);
  assert.ok(f.stops.length >= 1, 'stop kondu');
});

test('R313 süre doldu: fiyat dönmezse sinyal düşer, "kovalasaydık" kaydı kovalanacak fiyatla yazılır', async () => {
  const f = fixture({ onGtx: c => { c.bid = 100.02; c.ask = 100.04; } });
  const sp = createSpartacus(f.opts);
  await f.giris(sp);
  f.advance(301000);
  await sp._test.frenTick();
  const d = durum(sp);
  assert.equal(d.dolmadi, 1);
  assert.equal(d.bekleyen.length, 0);
  assert.equal(d.kacan.n, 1);
  const K = sp._test.fren.LIVE;
  assert.equal(K.kacan[0].base, 100.04, 'kovalanacak fiyat = IOC anındaki ask');
  assert.equal(K.kacan[0].neden, 'DOLMADI');
});

test('R313 bekleme sinyal mumunun sonunu geçmez (mum sonuna 5 dk yoksa bekleme mum sonu − 5 sn)', async () => {
  const f = fixture({ onGtx: c => { c.bid = 100.02; c.ask = 100.04; } });
  const sp = createSpartacus(f.opts);
  f.advance(400000); // sinyal mumu at + 599,999 sn'de biter → 400 sn sonra kalan ≈ 200 sn
  await f.giris(sp);
  const kalan = durum(sp).bekleyen[0].kalanSn;
  assert.ok(kalan > 180 && kalan < 200, 'mum sonu − 5 sn: ' + kalan);
  f.advance(kalan * 1000 + 1000);
  await sp._test.frenTick();
  assert.equal(durum(sp).dolmadi, 1, 'mum sonunda düştü');
});

test('R313 fiyat önce plan stopuna değdi: giriş yok, kaçan kaydı STOP_ONCE', async () => {
  const f = fixture({ onGtx: c => { c.bid = 100.02; c.ask = 100.04; } });
  const sp = createSpartacus(f.opts);
  await f.giris(sp);
  f.cur.bid = 98.9; f.cur.ask = 98.92; // LONG stop = 100 × (1 − %1) = 99
  await sp._test.frenTick();
  assert.equal(f.lotRows().length, 0, 'stop geçildikten sonra girilmez');
  const d = durum(sp);
  assert.equal(d.stopOnce, 1);
  assert.equal(sp._test.fren.LIVE.kacan[0].neden, 'STOP_ONCE');
});

test('R313 komutan meşgulken fren girmez (sinyal kaybolmaz, 3 sn sonra yeniden dener)', async () => {
  const f = fixture({ onGtx: c => { if (c.ask === 100.01) { c.bid = 100.02; c.ask = 100.04; } } });
  const sp = createSpartacus(f.opts);
  await f.giris(sp);
  f.cur.bid = 99.98; f.cur.ask = 100.0;
  sp._test.setCommanderBusy(true);
  const once = posts(f).length;
  await sp._test.frenTick();
  assert.equal(posts(f).length, once, 'meşgulken emir yok');
  assert.equal(durum(sp).bekleyen.length, 1);
  sp._test.setCommanderBusy(false);
  f.advance(3100);
  await sp._test.frenTick();
  assert.equal(f.lotRows().length, 1, 'meşgul bitince girdi');
});

test('R313 kısmi maker + fiyat kaçtı: dolan maker kısmı stoplu lot olur (yetim yok), fren listesine yazılmaz', async () => {
  const f = fixture({ maker: 'partial', onGtx: c => { c.bid = 100.02; c.ask = 100.04; } });
  const sp = createSpartacus(f.opts);
  await f.giris(sp);
  const lot = f.lotRows()[0];
  assert.ok(lot, 'kısmi lot');
  // R2544.317 TAM MARJ: fiyat P0'dan yalnız ≈0,03R kaçtı (sınır 0,25R) → eksik kısım MARKET ile tamamlanır, marj küçülmez.
  assert.equal(lot.qty, 1.999);
  assert.equal(lot.tamMarj.ilkOran, 0.5003, 'tamamlamadan önce yalnız maker kısmı (1 / 1,999)');
  assert.equal(lot.tamMarj.oran, 1);
  assert.ok(f.stops.length >= 2 && f.stops[f.stops.length - 1].quantity === 1.999, 'stop tam miktara yeniden kondu');
  const d = durum(sp);
  assert.equal(d.tavanKismi, 1, 'IOC kısmi sayacı (tamamlamadan önceki durum) korunur');
  assert.equal(d.kayit, 0);
  assert.equal(d.bekleyen.length, 0);
});

test('R313 SHORT: tavan = P0 bid; bid düştüyse dolmaz, bekler; geri gelince girer', async () => {
  const f = fixture({ side: 'SHORT', onGtx: c => { if (c.bid === 99.99) { c.bid = 99.96; c.ask = 99.98; } } });
  const sp = createSpartacus(f.opts);
  await f.giris(sp);
  const t = takers(f);
  assert.equal(t[0].params.price, '99.99');
  assert.equal(t[0].params.side, 'SELL');
  assert.equal(f.pos(), 0);
  assert.equal(durum(sp).kayit, 1);
  f.cur.bid = 100.0; f.cur.ask = 100.02;
  await sp._test.frenTick();
  const lot = f.lotRows()[0];
  assert.ok(lot && lot.side === 'SHORT');
  assert.ok(lot.entryPrice >= 99.99);
});

test('R313 fren KAPALI: eski yol (MARKET taker, bekleme listesi yok)', async () => {
  const f = fixture({ cfg: { kovalamaFreni: false }, onGtx: c => { c.bid = 100.02; c.ask = 100.04; } });
  const sp = createSpartacus(f.opts);
  await f.giris(sp);
  const t = takers(f);
  assert.equal(t.length, 1);
  assert.equal(t[0].params.type, 'MARKET');
  assert.equal(f.lotRows().length, 1, 'kovalayarak girdi (eski davranış)');
  assert.equal(durum(sp).acik, false);
  assert.equal(durum(sp).kayit, 0);
});

test('R313 fren anahtarı uçuştaki girişi POLICY_CHANGED ile düşürmez; kapatılınca bekleyenler düşer', async () => {
  const f = fixture({ onGtx: c => { c.bid = 100.02; c.ask = 100.04; writeConfig(f.root, { kovalamaFreni: false }); } });
  const sp = createSpartacus(f.opts);
  await f.giris(sp);
  assert.equal(sp.status().telemetry?.blocked?.SPARTACUS_COMMANDER_POLICY_CHANGED ?? 0, 0);
  assert.equal(durum(sp).kayit, 1, 'giriş başında açıktı: fren uygulandı');
  await sp._test.frenTick();
  assert.equal(durum(sp).bekleyen.length, 0, 'anahtar kapandı → bekleyen düştü');
  assert.equal(durum(sp).engel, 1);
});

test('R313 yeniden girişte IOC yine dolmazsa aynı P0 ve aynı bitiş ile yeniden yazılır; en çok 3 tekrar', async () => {
  const f = fixture({ onGtx: c => { c.bid = 100.02; c.ask = 100.04; } }); // her maker denemesinde fiyat yine kaçar
  const sp = createSpartacus(f.opts);
  await f.giris(sp);
  const ilk = durum(sp).bekleyen[0];
  for (let i = 0; i < 5; i++) {
    f.cur.bid = 99.98; f.cur.ask = 100.0;
    f.advance(3100);
    await sp._test.frenTick();
  }
  const d = durum(sp);
  assert.equal(f.lotRows().length, 0);
  assert.equal(d.tekrar, 3, 'en çok 3 tekrar');
  assert.equal(d.dolmadi, 1, 'tekrar sınırı → düştü');
  assert.equal(d.bekleyen.length, 0);
  assert.equal(sp._test.fren.LIVE.kacan[0].p0, ilk.p0, 'P0 değişmedi');
  assert.equal(sp._test.fren.LIVE.kacan[0].neden, 'TEKRAR_SINIRI');
});

test('R313 kaçan sinyalin "kovalasaydık" plan sonucu 1 dk mumlarla yazılır (canlı çıkış değil)', async () => {
  const at = Date.parse('2026-12-15T10:20:00+03:00'), t0 = Math.floor(at / 60000) * 60000;
  // kovalasaydık giriş 100.04; hedef 102, stop 99: 2. dakikada 99'un altına iner → STOP
  const k = [[t0, '100', '100.1', '99.9', '100'], [t0 + 60000, '100', '100.2', '99.95', '100.1'], [t0 + 120000, '100', '100.1', '98.8', '98.9']];
  const f = fixture({ klines: k, onGtx: c => { c.bid = 100.02; c.ask = 100.04; } });
  const sp = createSpartacus(f.opts);
  await f.giris(sp);
  f.advance(301000);
  await sp._test.frenTick();
  f.advance(4 * 3600e3);
  await sp._test.frenKarneTick();
  const d = durum(sp);
  assert.equal(d.kacan.cozulen, 1);
  assert.equal(d.kacan.stop, 1);
  assert.ok(d.kacan.planUsd < 0, 'kovalasaydık stop olurdu: ' + d.kacan.planUsd);
});

test('R313 kovalasaydık hesabı: aynı mumda stop ve hedef → HEDEF (frenin lehine yazılmaz); ücret %0,1', () => {
  const f = fixture();
  const sp = createSpartacus(f.opts);
  const at = Date.parse('2026-12-15T10:20:30+03:00'), t1 = Math.floor(at / 60000) * 60000 + 60000;
  const it = { side: 'LONG', stopAbs: 99, targetAbs: 102, base: 100, notional: 200, at };
  const iki = sp._test.frenPlanSonuc(it, [[t1, '100', '102.5', '98.5', '100']], at + 120e3);
  assert.equal(iki.sonuc, 'HEDEF');
  assert.equal(iki.netUsd, 3.8, '(102 − 100) × 2 − 0,2 ücret');
  const stop = sp._test.frenPlanSonuc(it, [[t1, '100', '100.5', '98.9', '99']], at + 120e3);
  assert.equal(stop.sonuc, 'STOP');
  assert.equal(stop.netUsd, -2.2);
  const once = sp._test.frenPlanSonuc(it, [[t1 - 60000, '100', '105', '90', '100']], at + 120e3);
  assert.equal(once.durum, 'SURUYOR', 'sinyal dakikasının mumu sayılmaz');
});

test('R313 yeniden girişte IOC tavanı ilk P0ı aşmaz (fiyat yeniden giriş anında bir tick kaçsa da)', async () => {
  const f = fixture();
  const sp = createSpartacus(f.opts);
  const r = await sp.openLot({ cand: { sym: 'SOLUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', px: 100, stopPct: 0.01, targetPct: 0.02, fren: { p0: 100.0, at: f.at, tekrar: 0 } },
    book: { bid: 99.99, ask: 100.01, bq: 100, aq: 100 }, signalClosedAt: null, entryStyle: 'MARKET_NOW', leverageWant: 10, commanderPermit: { mode: 'LIVE', policy: writeConfig(f.root, {}) } });
  const t = takers(f);
  assert.equal(t[0].params.price, '100', 'tavan = ilk P0 (100.00), defter ask 100.01 değil');
  assert.equal(r.ok, false);
  assert.equal(r.reason, 'SPARTACUS_LIMIT_UNFILLED');
  assert.equal(f.pos(), 0);
});

test('R313 kaynak bağlantıları: Office düğmesi + satır, sunucu izin listesi, defter byFren', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const off = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(src, /byFren: groupBy/);
  assert.match(src, /kovalamaFreni: frenStatus\(\)/);
  assert.match(srv, /'kovalamaFreni'/);
  const os2 = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'office-server.js'), 'utf8');
  assert.match(os2, /'gelecekCanli', 'kovalamaFreni', 'roiAvci', 'top6Model'[^\]]*\]\) if \(typeof b\[k\] === 'boolean'\)/, 'Office sunucusu fren anahtarını çekirdeğe geçirir');
  assert.match(off, /id="spBtnFren"/);
  assert.match(off, /KOVALAMA FRENİ/);
  assert.match(off, /spSave\(\{kovalamaFreni:/);
});

for(const wait of [3000,127000])test('R341 Top3 original signal timestamp survives price return at '+wait+' ms',async()=>{
 const f=fixture({onGtx:c=>{if(c.ask===100.01){c.bid=100.02;c.ask=100.04}}});
 const sp=createSpartacus(f.opts);
 try{
   await f.giris(sp,{arenaAt:f.at});
   assert.equal(durum(sp).bekleyen.length,1);
   const sent=posts(f).length;f.advance(wait);f.cur.ask=100;f.cur.bid=99.98;
   await sp._test.frenTick();
   assert.equal(f.lotRows().length,wait>15000?0:1);
   if(wait>15000)assert.equal(posts(f).length,sent);
   assert.equal(durum(sp).bekleyen.length,0)
 }finally{sp.stop()}
});
test('R341 stale and future live commander permission cannot place orders even with a fresh book',async()=>{
 for(const delta of [-15001,1,NaN]){
   const f=fixture(),sp=createSpartacus(f.opts);
   try{await f.giris(sp,{arenaAt:f.at+delta});assert.equal(posts(f).length,0);assert.equal(f.pos(),0)}finally{sp.stop()}
 }
});

test('R341/R344 1m rollover allowed; 15m thesis rollover cancels before order',async()=>{
 const f=fixture();f.cand.entryContext={at:f.at,reviewSeven:{frames:{'15m':{at:Math.floor(f.at/900000)*900000-1,status:'CURRENT'}}}};
 const sp=createSpartacus(f.opts);f.advance(900001);
 assert.equal(await sp._test.executeApprovedEntry({sym:f.cand.sym,uRow:f.uRow,cand:{...f.cand},signalClosedAt:null,jev:null,evInfo:null,gx:null,micro:null,liq:null,deriv:null,comm:null,entryStyle:'MARKET_NOW',levWant:10,commanderPermit:{mode:'LIVE',policy:writeConfig(f.root,{})}}),'SPARTACUS_REVIEW_NEW_CANDLE');
 assert.equal(posts(f).length,0);assert.equal(f.pos(),0);
});
test('R341 reliable reversal blocks stale approval before POST but not on one print',async()=>{
 for(const n of [1,8]){
 const f=fixture();f.cand.mmDecision={at:f.at-10,tapeReliable:true,flow3s:.8};
 const w={n,usd:1500,depth:true,response:-1,flow:-.9};
 f.opts.mmObserver={read:()=>({at:f.at,state:'OBSERVED',tradeAgeMs:10,bookAt:f.at,short:w,trend:w,LONG:{phase:'WATCH'},SHORT:{phase:'WATCH'}}),record(){}};
 const sp=createSpartacus(f.opts);const result=await f.open(sp);
 if(n===1){assert.equal(result.ok,true);assert.ok(f.pos()>0)}
 else {assert.equal(result.reason,'SPARTACUS_REVIEW_FLOW_REVERSAL');assert.equal(posts(f).length,0)}
 }
});
