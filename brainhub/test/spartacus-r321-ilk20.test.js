'use strict';
// R2544.321 İLK 20 SN (kullanıcı 16.12: "kaybedenler artıya geçmedi ise kaybedenleri erken kapatırız"; "ekle deploy et").
// Girişten sonraki ilk 20 sn'deki gerçek işlem fiyatları (aggTrades) hiç giriş fiyatının lehine geçmediyse lot kapanır.
// Ölçüm (docs/raporlar/2026-12-16-TOP6-MODEL-VE-ILK20SN.md): 403 CANLI işlem, +55,52 $, t 2,15, iki yarı artı.
// Veri yok / eksik / hata → hiçbir şey yapılmaz. TOP6-MODEL ve ROI AVCI lotları muaf. Sahte borsa, uydurma anahtar, ağ yok.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig, readConfig, ILK20, ilk20Karar } = require('../spartacus');

const T0 = Date.parse('2026-12-16T12:00:00Z');
const tr = (ms, p, a) => ({ a: a ?? ms, p: String(p), q: '1', T: T0 + ms, m: false });

test('R321 karar: ölçümdeki tanım (girişten sonraki işlemler, 20. sn dahil; eşitlik artı sayılmaz); LONG / SHORT simetrik', () => {
  assert.equal(ILK20.pencereMs, 20000); assert.equal(ILK20.surum, 'R2544.321');
  const w = { entry: 100, from: T0, to: T0 + 20000 };
  assert.equal(ilk20Karar([tr(500, 99.9), tr(9000, 100.01), tr(15000, 99.5)], { ...w, side: 'LONG' }).durum, 'ARTI_GORDU');
  const yok = ilk20Karar([tr(500, 99.9), tr(9000, 100), tr(19999, 99.5)], { ...w, side: 'LONG' });
  assert.equal(yok.durum, 'ARTI_YOK'); assert.equal(yok.maxPct, 0); assert.equal(yok.sonPx, 99.5); assert.equal(yok.n, 3);
  assert.equal(ilk20Karar([tr(0, 101), tr(20001, 101), tr(3000, 99)], { ...w, side: 'LONG' }).durum, 'ARTI_YOK', 'giriş anındaki ve 20. sn sonrası işlem sayılmaz');
  assert.equal(ilk20Karar([tr(20000, 100.5)], { ...w, side: 'LONG' }).durum, 'ARTI_GORDU', '20. sn dahil');
  assert.equal(ilk20Karar([tr(400, 99.99)], { ...w, side: 'SHORT' }).durum, 'ARTI_GORDU');
  assert.equal(ilk20Karar([tr(400, 100.2)], { ...w, side: 'SHORT' }).durum, 'ARTI_YOK');
  assert.equal(ilk20Karar([], { ...w, side: 'LONG' }).durum, 'VERI_YOK');
  assert.equal(ilk20Karar([tr(400, 99)], { ...w, side: 'X' }).durum, 'VERI_YOK');
});

function harness({ trades = () => [], live = true, ilk20Kural = true } = {}) {
  const box = { now: T0, px: 100, aggCalls: [], closes: [] };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r321-'));
  writeConfig(root, { commanderScan: true, test: !live, live, committeeEnabled: false, jevEnabled: false, marginQuote: 30, leverage: 10, maxPositions: 2, ilk20Kural, top6Model: false });
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => box.now, autoTimers: false, testMode: () => !live, armed: () => true,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }), fetchUniverse: async () => [], fetchFrames: async () => null,
    fetchBook: async () => ({ bid: box.px - 0.01, ask: box.px + 0.01, bq: 500, aq: 500, receivedAt: box.now, exchangeAt: box.now - 20 }),
    streamSnapshotOf: () => ({ available: true, bid: box.px - 0.01, ask: box.px + 0.01, ageMs: 100, asOf: box.now - 100 }),
    transport: {
      async _fetchJson(_m, ep, { params = {}, signed } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'XUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 25 }] }];
        if (ep === '/fapi/v1/leverage') return { symbol: params.symbol, leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/aggTrades') { assert.equal(signed, false, 'işlem bandı imzasız'); box.aggCalls.push({ ...params }); return trades(params, box); }
        if (ep === '/fapi/v1/order') {
          if (params.reduceOnly === 'true' || String(params.newClientOrderId || '').startsWith('SPX')) { box.closes.push(params); return { symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: String(box.px) }; }
          box.qty = Number(params.quantity); return { symbol: params.symbol, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: '100.00' };
        }
        if (ep === '/fapi/v1/userTrades') {
          const q = box.closes.length ? Number(box.closes[0].quantity) : 0;
          return box.closes.length ? [{ time: box.now, side: 'SELL', qty: String(q), price: String(box.px), realizedPnl: String((box.px - 100) * q), commission: '0.03', orderId: 9 }] : [];
        }
        if (ep === '/fapi/v1/klines') return [];
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 901 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  return { sp, box, root };
}
const cand = { sym: 'XUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', px: 100, stopPct: 0.02, targetPct: 0.04 };
const book = { bid: 99.99, ask: 100.01, bq: 500, aq: 500 };
const lotOf = sp => [...sp._test.lots.values()].find(l => l.sym === 'XUSDT');

test('R321 uçtan uca: 20 sn\'de hiç lehe geçmedi → 21,5 sn\'de MARKET ile kapanır; ders + plan karnesi yazılır', async () => {
  const { sp, box } = harness({ trades: (p, b) => [{ a: 1, p: '99.95', q: '2', T: Number(p.startTime) + 300 }, { a: 2, p: '99.90', q: '1', T: Number(p.startTime) + 19000 }] });
  assert.equal((await sp.openLot({ cand, book })).ok, true);
  const lot = lotOf(sp), acilis = lot.openedAt;
  box.now = acilis + 20000; await sp._test.ilk20Tick();
  assert.equal(box.aggCalls.length, 0, '20 + 1,5 sn dolmadan bakılmaz (ölçüm penceresi tamamlansın)');
  box.now = acilis + 21500; box.px = 99.9; await sp._test.ilk20Tick();
  assert.equal(box.aggCalls.length, 1);
  assert.equal(box.aggCalls[0].startTime, String(acilis + 1)); assert.equal(box.aggCalls[0].endTime, String(acilis + 20000));
  assert.equal(box.closes.length, 1); assert.equal(box.closes[0].type, 'MARKET');
  assert.equal(lotOf(sp), undefined);
  const les = sp._test.brain.all().find(x => x.id === lot.id);
  assert.equal(les.why, 'ILK20_ARTI_YOK'); assert.equal(les.ilk20.durum, 'ARTI_YOK'); assert.equal(les.ilk20.n, 2);
  const st = sp.status();
  assert.equal(st.ilk20.grup.KESILDI.n, 1); assert.equal(st.ilk20.sayac.ARTI_YOK, 1);
  assert.equal(st.cikisGolge.ilk20.bekleyen, 1, 'plana bırakılsaydı karnesi bekliyor');
  await sp._test.ilk20Tick(); assert.equal(box.aggCalls.length, 1, 'lot başına bir kez');
});

test('R321 lehe geçtiyse tutulur; veri yok / borsa hatası / eksik sayfa → hiçbir şey yapılmaz', async () => {
  const durumlar = [
    ['ARTI_GORDU', p => [{ a: 1, p: '100.2', q: '1', T: Number(p.startTime) + 5000 }]], // R2544.327: lehte en az +0,05R
    ['VERI_YOK', () => []],
    ['HATA', () => { throw Object.assign(new Error('zaman aşımı'), { status: 0 }); }],
    ['EKSIK', p => Array.from({ length: 1000 }, (_, i) => ({ a: i + 1, p: '99.9', q: '1', T: Number(p.startTime) }))] // aynı ms'de 1000 işlem: ilerleme yok
  ];
  for (const [beklenen, trades] of durumlar) {
    const { sp, box } = harness({ trades });
    assert.equal((await sp.openLot({ cand, book })).ok, true);
    const lot = lotOf(sp); box.now = lot.openedAt + 21500; await sp._test.ilk20Tick();
    assert.equal(box.closes.length, 0, beklenen + ': kapanmaz'); assert.equal(lotOf(sp).ilk20.durum, beklenen);
  }
});

test('R321 sayfalama: ilk 1000 işlem eksi, devamında artı → tutulur; kural kapalıyken yalnız kaydedilir', async () => {
  const sayfali = (p) => Number(p.startTime) % 1000 === 1
    ? Array.from({ length: 1000 }, (_, i) => ({ a: i + 1, p: '99.9', q: '1', T: Number(p.startTime) + Math.floor(i / 100) }))
    : [{ a: 5000, p: '100.3', q: '1', T: Number(p.startTime) + 9000 }];
  const a = harness({ trades: sayfali });
  assert.equal((await a.sp.openLot({ cand, book })).ok, true);
  const lot = lotOf(a.sp);
  assert.equal(lot.openedAt % 1000, 0, 'test varsayımı: açılış tam saniyede');
  a.box.now = lot.openedAt + 21500; await a.sp._test.ilk20Tick();
  assert.equal(a.box.aggCalls.length, 2); assert.equal(a.box.aggCalls[1].startTime, String(lot.openedAt + 1 + 9));
  assert.equal(a.box.closes.length, 0); assert.equal(lotOf(a.sp).ilk20.durum, 'ARTI_GORDU');

  const k = harness({ ilk20Kural: false, trades: p => [{ a: 1, p: '99.8', q: '1', T: Number(p.startTime) + 100 }] });
  assert.equal(readConfig(k.root).ilk20Kural, false);
  assert.equal((await k.sp.openLot({ cand, book })).ok, true);
  const l2 = lotOf(k.sp); k.box.now = l2.openedAt + 21500; await k.sp._test.ilk20Tick();
  assert.equal(k.box.closes.length, 0, 'kural kapalı: kapanmaz'); assert.equal(lotOf(k.sp).ilk20.durum, 'ARTI_YOK'); assert.equal(lotOf(k.sp).ilk20.kuralAcik, false);
});

test('R321 muafiyet ve geç kalma: ROI AVCI / TOP6 lotuna bakılmaz; 60 sn geçmiş lota (ör. yeniden açılış) dokunulmaz', async () => {
  const { sp, box } = harness({ trades: p => [{ a: 1, p: '99', q: '1', T: Number(p.startTime) + 100 }] });
  assert.equal((await sp.openLot({ cand, book })).ok, true);
  const lot = lotOf(sp);
  lot.roiAvci = { surum: 'R2544.315' }; box.now = lot.openedAt + 21500; await sp._test.ilk20Tick();
  assert.equal(box.aggCalls.length, 0); delete lot.roiAvci;
  lot.top6Model = { saat: 1 }; await sp._test.ilk20Tick(); assert.equal(box.aggCalls.length, 0); delete lot.top6Model;
  box.now = lot.openedAt + 61000; await sp._test.ilk20Tick();
  assert.equal(box.aggCalls.length, 0); assert.equal(box.closes.length, 0); assert.equal(lot.ilk20.durum, 'GEC_KALDI');
});

test('R321 kaynak bağlantıları: zamanlayıcı, ayar anahtarı, Office düğmesi + satır, izin listeleri', () => {
  const src = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');
  const sp = src('spartacus.js');
  assert.match(sp, /setInterval\(\(\) => \{ ilk20Tick\(\)/);
  assert.match(sp, /ilk20Kural: c\.ilk20Kural !== false/);
  assert.match(sp, /ilk20Kural: _i20, erkenKismi: _ek, zirveBekcisi: _zb, zararBekcisi: _zrb,(?: sizmaBirligi: _szb,)?(?: hayaletBirligi: _hyb,)?(?: superpozisyon: _spz,)? \.\.\.r \} = c/, 'anahtar uçuştaki girişi iptal etmez');
  assert.match(src('server.js'), /'top6ModelMarj','ilk20Kural'[\],]/); // R2544.325: ardından 'atesleme' gelebilir
  assert.match(src('office-dashboard/office-server.js'), /'top6Model', 'ilk20Kural'(?:, '[A-Za-z0-9]+')*\]\) if \(typeof b\[k\] === 'boolean'\)/);
  const html = src('office-dashboard/public/office.html');
  assert.match(html, /id="spBtnIlk20"/); assert.match(html, /wire\('spBtnIlk20',\(\)=>spSave\(\{ilk20Kural:cfg\.ilk20Kural===false\}\)\)/);
  assert.match(html, /⏱ İLK 20 SN/);
});

test('R321 Office betiği tarayıcıda derlenir (16.12 kum havuzu: aynı adlı ikinci "gg" bütün sayfayı boş bırakıyordu)', () => {
  const vm = require('node:vm');
  const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  const betikler = [...html.matchAll(/<script(?![^>]*\bsrc=)[^>]*>([\s\S]*?)<\/script>/g)].map(m => m[1]).filter(x => x.trim());
  assert.ok(betikler.length >= 1);
  for (const [i, kod] of betikler.entries()) assert.doesNotThrow(() => new vm.Script(kod, { filename: 'office-inline-' + i + '.js' }), 'satır içi betik ' + i);
});

