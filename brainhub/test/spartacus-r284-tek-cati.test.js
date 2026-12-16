'use strict';
// R2544.284 TEK ÇATI SPARTACUS (kullanıcı 09.12: "spartacus sepet veya başka bir strateji tek strateji altında birleşecek spartacus adı altında";
// "top 3 ve top 6 ve adayları btc nin durumuna bakmaz"; "test yapmak istemiyorum ... direk canlıdan başlayacağız").
// SEPET kendi emrini açmaz, SPARTACUS'un ajanıdır; BTC kıyası JEV paketinden çıktı; SPARTACUS'un tek CANLI zarar sınırı -30 $.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, readConfig, writeConfig, SPARTACUS_VERSION } = require('../spartacus');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

const T0 = Date.parse('2026-12-09T13:00:00Z');
function harness({ live = true, sepetAgent = null } = {}) {
  const box = { now: T0, orders: [], qty: 0, events: [] };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r284-'));
  writeConfig(root, { commanderScan: true, test: false, live: false, committeeEnabled: false, jevEnabled: false, marginQuote: 40, leverage: 10, maxPositions: 2 }, T0 - 3600e3);
  if (live) writeConfig(root, { live: true }, T0 - 600e3); // CANLI 10 dk önce açıldı
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => box.now, autoTimers: false, testMode: () => false, armed: () => true, sepetAgent, journal: (k, sym, ev) => box.events.push({ k, sym, ev }),
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }), fetchUniverse: async () => [], fetchFrames: async () => null,
    fetchBook: async () => ({ bid: 92, ask: 92.01, bq: 500, aq: 500, receivedAt: box.now, exchangeAt: box.now - 20 }),
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'XUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v3/positionRisk') return box.qty ? [{ symbol: 'XUSDT', positionSide: 'BOTH', positionAmt: String(box.qty) }] : [];
        if (ep === '/fapi/v1/order') { box.orders.push(params); if (params.reduceOnly === 'true') box.qty = 0; return { symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: '92' }; }
        if (ep === '/fapi/v1/userTrades') return [];
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 77 }; }, async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  return { sp, box, root };
}
const lesson = (id, netUsd, minAgo, mode = 'LIVE') => ({ id, mode, sym: 'YUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', entryAt: new Date(T0 - (minAgo + 5) * 60e3).toISOString(),
  exitAt: new Date(T0 - minAgo * 60e3).toISOString(), fillsVerified: true, grossUsd: netUsd + 0.4, feeUsd: 0.4, netUsd, rMultiple: netUsd / 8, why: 'STOP' });

test('R2544.284 sürüm ve tek zarar sınırı ayarı: varsayılan 30 $, 5-1000 $ arası; CANLI anahtarı açıldığı an sayım başlar, eski tetik silinir', () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.320-SPARTACUS');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r284c-'));
  let c = readConfig(root); assert.equal(c.liveLossLimitUsd, 30); assert.equal(c.liveAt, null); assert.equal(c.lossHitAt, null);
  assert.equal(writeConfig(root, { liveLossLimitUsd: 2 }).liveLossLimitUsd, 5); assert.equal(writeConfig(root, { liveLossLimitUsd: 5000 }).liveLossLimitUsd, 1000);
  writeConfig(root, { liveLossLimitUsd: 30, lossHitAt: '2026-12-09T10:00:00.000Z', lossHitUsd: -31 });
  c = writeConfig(root, { live: true }, T0); assert.equal(c.live, true); assert.equal(c.liveAt, new Date(T0).toISOString()); assert.equal(c.lossHitAt, null); assert.equal(c.lossHitUsd, null);
  c = writeConfig(root, { marginQuote: 40 }, T0 + 60e3); assert.equal(c.liveAt, new Date(T0).toISOString(), 'CANLI açıkken başka ayar sayım başlangıcını değiştirmez');
  assert.equal(writeConfig(root, { liveAt: 'bozuk' }).liveAt, null, 'bozuk zaman kabul edilmez');
});

test('R2544.284 zarar sınırı: CANLI açıldıktan önceki ve TEST kapanışlar sayılmaz; sınırın üstünde hiçbir şey olmaz', async () => {
  const { sp, root } = harness();
  sp._test.brain.record(lesson('a', -50, 30)); // CANLI açılmadan önce (30 dk önce kapandı)
  sp._test.brain.record(lesson('b', -40, 3, 'TEST'));
  sp._test.brain.record(lesson('c', -12.5, 4));
  const L = await sp.lossCheck();
  assert.equal(L.closed, 1); assert.equal(L.realized, -12.5); assert.equal(L.total, -12.5); assert.equal(L.limit, 30);
  assert.equal(readConfig(root).live, true); assert.equal(readConfig(root).lossHitAt, null);
  assert.equal(sp.status().zararSiniri.limitUsd, 30); assert.equal(sp.status().zararSiniri.simdi.total, -12.5);
});

test('R2544.284 zarar sınırı: kapanan + açık CANLI lotların anlık sonucu -30 $ altına inince CANLI anahtarı kapanır, açık CANLI lot kapatılır; TEST e geçilmez', async () => {
  const { sp, box, root } = harness();
  sp._test.brain.record(lesson('c', -18, 4));
  box.qty = 4;
  const lot = { id: 'L1', mode: 'LIVE', sym: 'XUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', status: 'OPEN', qty: 4, origQty: 4, entryPrice: 100, curPct: -0.02,
    marginQuote: 40, leverage: 10, slPct: 0.03, stopPx: 97, openedAt: T0 - 120e3, stopAlgoId: null, hedge: false };
  sp._test.lots.set('XUSDT', lot);
  let L = sp.liveLoss(); assert.equal(L.openLots, 1); assert.ok(Math.abs(L.unrealized - (-8 - 0.4)) < 1e-6, 'açık lot -%2 × 400 $ − ücret: ' + L.unrealized);
  assert.ok(L.total > -30, 'henüz sınırın üstünde: ' + L.total);
  L = await sp.lossCheck(); assert.equal(L.hit, undefined); assert.equal(box.orders.length, 0);
  lot.curPct = -0.04; // -16 $ açık → toplam ≈ -34,4 $
  L = await sp.lossCheck();
  assert.equal(L.hit, true); assert.ok(L.total <= -30, 'toplam ' + L.total);
  const c = readConfig(root); assert.equal(c.live, false, 'CANLI anahtarı kapandı'); assert.equal(c.test, false, "TEST'e geçilmez (kullanıcı 09.12)"); assert.ok(c.lossHitAt); assert.ok(c.lossHitUsd <= -30);
  assert.ok(box.orders.some(o => o.reduceOnly === 'true' && o.side === 'SELL' && o.symbol === 'XUSDT'), 'açık CANLI lot piyasadan kapatıldı');
  const ev = box.events.find(e => e.k === 'SPARTACUS_ZARAR_SINIRI'); assert.ok(ev, 'günlüğe yazıldı'); assert.equal(ev.ev.action, 'CANLI_ANAHTARI_KAPANDI'); assert.equal(ev.ev.closed.length, 1);
  assert.equal(sp.status().zararSiniri.tetiklendi, c.lossHitAt);
  const again = await sp.lossCheck(); assert.equal(again, null, 'CANLI kapalıyken yeniden tetiklenmez');
});

test('R2544.284 SEPET ajanı: SPARTACUS durumunda AL/SAT adayı ve sıra görünür, ajan listesinde SEPET var; ajan bağlı değilse durum bozulmaz', () => {
  const view = { at: new Date(T0 - 60e3).toISOString(), by: 'KURAL', long: 'AUSDT', short: 'BUSDT', sira: [{ sym: 'AUSDT', rank: 1, score: 0.4 }, { sym: 'CUSDT', rank: 2, score: 0.1 }, { sym: 'BUSDT', rank: 3, score: -0.3 }] };
  let { sp } = harness({ live: false, sepetAgent: () => view });
  let st = sp.status();
  assert.equal(st.sepetAjan.long, 'AUSDT'); assert.equal(st.sepetAjan.short, 'BUSDT'); assert.equal(st.sepetAjan.sira.length, 3);
  const ag = st.agents.find(a => a.id === 'SEPET'); assert.equal(ag.durum, 'AKTIF'); assert.match(ag.not, /AL A/);
  ({ sp } = harness({ live: false, sepetAgent: () => { throw new Error('henüz tanımlı değil'); } }));
  st = sp.status(); assert.equal(st.sepetAjan, null); assert.equal(st.agents.find(a => a.id === 'SEPET').durum, 'BAGLI_DEGIL');
});

test('R2544.284 bağlantılar: SEPET emir açmaz (sunucu 409), BTC bağlamı pakete girmez, zarar sınırı Office ten ayarlanır ve CANLI onayında yazılı', () => {
  const srv = read('server.js'), osrv = read('office-dashboard/office-server.js'), html = read('office-dashboard/public/office.html'), sp = read('spartacus.js'), jd = read('jev-decision.js');
  assert.match(srv, /SEPET_SPARTACUS_AJANI/); assert.match(srv, /Promise\.resolve\(null\),/); assert.match(srv, /'liveLossLimitUsd','makerGiris','gelecekCanli','kovalamaFreni','roiAvci','top6Model','top6ModelMarj'\];/); // R2544.316 ROI AVCI anahtarı da // R2544.311 maker giriş + GELECEK canlı anahtarları, R2544.313 kovalama freni
  assert.match(osrv, /'maxSpreadBps', 'liveLossLimitUsd', 'top6ModelMarj'\]/); // R2544.320 TOP6 marjı da
  assert.doesNotMatch(sp, /bench15Pp|benchmarkComparison\(/, 'SPARTACUS kapılarında BTC kıyası yok');
  assert.doesNotMatch(jd, /BTC is context, not an automatic direction veto/);
  assert.match(html, /function spTekCati\(sp\)/); assert.match(html, /CANLI ZARAR SINIRI: -\$\{cfg\.liveLossLimitUsd\?\?30\} \$/);
  assert.match(html, /SEPET — SPARTACUS ajanı/);
  const dep = read('jev-brain/JEV-TEST-DEPLOY.ps1');
  assert.match(dep, /LANES_NONE_SELECTED/); assert.match(dep, /SPARTACUS yazin/);
});
