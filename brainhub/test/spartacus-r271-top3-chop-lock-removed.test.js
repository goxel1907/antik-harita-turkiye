'use strict';
// R2544.271 (kullanıcı 07.12 akşam: "top 3'e genel işlem açıyoruz, engellemek nedir? saçma … kaldır komple top 3'te"):
// 3 sa / 6 sa testere kilidi (R2544.261) Top-3 hattında kalktı. Yerine yeni süzgeç YOK (JEV'in karar alanı daraltılmaz).
// Kilit olsaydı engellenecek Top-3 girişi lot ve ders kaydına "eskiKilit" olarak yazılır; sonucu ileriye ölçülür.
// Top-3 dışındaki hatlarda kilit aynen sürer; 30 dk aynı yön / 12 dk ters yön stop soğuması değişmedi.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig, SPARTACUS_VERSION } = require('../spartacus');

function harness({ stopsAgoMin, stopSide = 'LONG' }) {
  const box = { now: Date.parse('2026-12-07T19:00:00Z') };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r271-'));
  writeConfig(root, { commanderScan: true, test: false, live: true, committeeEnabled: false, jevEnabled: false, marginQuote: 30, leverage: 10, maxPositions: 2 });
  const spDir = path.join(root, 'data', 'spartacus');
  fs.mkdirSync(spDir, { recursive: true });
  fs.writeFileSync(path.join(spDir, 'spartacus-lessons.json'), JSON.stringify(stopsAgoMin.map((m, i) => ({
    id: 'seed' + i, mode: 'LIVE', sym: 'STRKUSDT', side: stopSide, setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    why: 'STOP', fillsVerified: true, netUsd: -4, rMultiple: -1, exitAt: new Date(box.now - m * 60e3).toISOString()
  }))));
  const orders = [];
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => box.now, autoTimers: false, testMode: () => false, armed: () => true,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }),
    fetchUniverse: async () => [], fetchFrames: async () => null,
    fetchBook: async () => ({ bid: 99.99, ask: 100.01, bq: 500, aq: 500, receivedAt: box.now, exchangeAt: box.now - 50 }),
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'STRKUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 25 }] }];
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') return { symbol: params.symbol, leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order') { orders.push(params); return { symbol: params.symbol, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: '100.00' }; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 901 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  return { sp, box, orders };
}
const book = { bid: 99.99, ask: 100.01, bq: 500, aq: 500 };
const top3 = side => ({ sym: 'STRKUSDT', side, setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, px: 100, stopPct: 0.015, targetPct: 0.06 });
const std = side => ({ sym: 'STRKUSDT', side, setup: 'JEV_COMMANDER_15M', px: 100, stopPct: 0.015, targetPct: 0.06 });

test('R2544.271 sürüm etiketi', () => { assert.equal(SPARTACUS_VERSION, 'R2544.363-SPARTACUS'); });

test('R2544.271 Top-3: 3 saatte 2 stop sonrası 3 saatlik kilit YOK; giriş açılır ve "eskiKilit" ölçüm etiketi lota ve derse yazılır', async () => {
  const { sp, orders } = harness({ stopsAgoMin: [80, 20] });
  const r = await sp.openLot({ cand: top3('SHORT'), book });
  assert.equal(r.ok, true, 'Top-3 girişi kilitle durmamalı: ' + r.reason);
  assert.ok(orders.length >= 1, 'gerçek emir yolu çalıştı (uydurma borsa)');
  const lot = [...sp._test.lots.values()].find(l => l.sym === 'STRKUSDT');
  assert.deepEqual(lot.eskiKilit, { stops3h: 2, stops6h: 2, kilitDk: 180, sonStopOnceDk: 20 });
  assert.equal(sp._test.telemetry.top3EskiKilitGirisleri, 1);
  assert.equal(sp._test.telemetry.chopCooldownSkips, 0);
  await sp._test.finalize({ ...lot }, 'STOP');
  const les = sp._test.brain.all().find(x => x.id === lot.id);
  assert.deepEqual(les.eskiKilit, lot.eskiKilit, 'ders kaydı eski kilidin engelleyeceği girişi taşır');
});

test('R2544.271 Top-3: 6 saatte 3 stop sonrası 6 saatlik kilit de YOK; etiket 360 dk der', async () => {
  const { sp } = harness({ stopsAgoMin: [300, 200, 100] });
  const r = await sp.openLot({ cand: top3('SHORT'), book });
  assert.equal(r.ok, true, r.reason);
  const lot = [...sp._test.lots.values()].find(l => l.sym === 'STRKUSDT');
  assert.deepEqual(lot.eskiKilit, { stops3h: 1, stops6h: 3, kilitDk: 360, sonStopOnceDk: 100 });
});

test('R2544.271 Top-3 dışı hat: kilit aynen sürer (SPARTACUS_CHOP_COOLDOWN)', async () => {
  const { sp, orders } = harness({ stopsAgoMin: [80, 20] });
  const r = await sp.openLot({ cand: std('SHORT'), book });
  assert.equal(r.ok, false); assert.equal(r.reason, 'SPARTACUS_CHOP_COOLDOWN'); assert.equal(orders.length, 0);
});

test('R2544.271 değişmeyenler: Top-3 aynı yön 30 dk stop soğuması durur; kilit süresi geçmişse etiket yazılmaz', async () => {
  const same = harness({ stopsAgoMin: [80, 20] });
  const r1 = await same.sp.openLot({ cand: top3('LONG'), book });
  assert.equal(r1.ok, false); assert.equal(r1.reason, 'SPARTACUS_COOLDOWN', 'aynı yönde son stoptan 20 dk: 30 dk soğuma değişmedi');
  const old = harness({ stopsAgoMin: [190, 185] }); // iki stop da 3 saatten eski, 6 saatte yalnız 2 stop: eski kurala göre de kilit yoktu
  const r2 = await old.sp.openLot({ cand: top3('SHORT'), book });
  assert.equal(r2.ok, true, r2.reason);
  const lot = [...old.sp._test.lots.values()].find(l => l.sym === 'STRKUSDT');
  assert.equal(lot.eskiKilit, null, 'eski kilit zaten bitmiş olsaydı etiket yok');
});

test('R2544.271 tarama: Top-3 satırı testere soğumasıyla atlanmaz, Top-3 dışı satır atlanır (kaynak sözleşmesi)', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.match(src, /if \(oldChop && !isTop3Cand\) return \{ lastAt, cdMs: oldChop\.cdMs, chop: true/);
  assert.match(src, /return \{ lastAt, cdMs, chop: false, stops: stops3h, eskiKilit, eskiBekleme \};/);
  assert.match(src, /const eskiCdMs = sameSideStop \? 1800e3 : \(oppSideStop \? 720e3 : \(hilalKarli \? HILAL_HIZ\.karliSogumaMs : \(isTop3Cand \? 180e3 : \(cfg\.cooldownMin \* 60e3\)\)\)\);/, 'stop soğumaları önce gelir; R2544.354 yalnız Hilal + kârlı kapanışta 180 sn yerine 20 sn');
});
