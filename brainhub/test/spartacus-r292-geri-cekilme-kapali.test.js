'use strict';
// R2544.292 GERİ ÇEKİLME GİRİŞİ KAPALI (kullanıcı onayı 09.12, Sistem Kitabı: "tek sürümde tek değişiklik"):
// JEV onayından sonra emir hemen gider (kullanıcı kuralı 3 "gecikme yok"). R273 0,25R CANLI 23 işlem −21,94 $.
// Canlı ayar dosyasındaki 0,25 kurulumdan sonraki ilk açılışta bir kez 0'a çekilir; CANLI/TEST anahtarı, marj, kaldıraç, liveAt aynen kalır.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, readConfig, writeConfig, DEFAULT_CFG, SPARTACUS_VERSION } = require('../spartacus');

const T0 = Date.parse('2026-12-09T22:00:10Z');
// Canlıdaki R292 öncesi dosyanın biçimi (Office anlık görüntüsü 09.12 23:00; işaret alanı YOK)
const ESKI = { enabled: true, test: false, live: false, longEnabled: true, shortEnabled: true, jevEnabled: true, commanderScan: true, top3IgnitionEnabled: false,
  committeeEnabled: true, marginQuote: 20, leverage: 10, maxPositions: 2, entryMode: 'MARKET', maxSpreadBps: 14, minQuoteVolume: 15e6, minStopPct: 0.0055,
  maxStopPct: 0.035, minRR: 2, minLiqRoomR: 1.5, evMinR: 0.05, jevConfMin: 0.04, maxDriftBps: 25, scanEverySec: 45, manageEverySec: 15, cooldownMin: 15,
  geriCekilmeR: 0.25, geriCekilmeBeklemeSn: 300, liveLossLimitUsd: 30, liveAt: '2026-12-09T11:38:43.026Z', lossHitAt: null, lossHitUsd: null };

function eskiKok(extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r292-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'spartacus.json'), JSON.stringify({ ...ESKI, ...extra }, null, 2));
  return root;
}
const ham = root => JSON.parse(fs.readFileSync(path.join(root, 'config', 'spartacus.json'), 'utf8'));

function harness(root) {
  const box = { now: T0, bid: 99.99, ask: 100.01, orders: [] };
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => box.now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'UYDURMA', apiSecret: 'UYDURMA' }), fetchUniverse: async () => [], fetchFrames: async () => null,
    fetchBook: async () => ({ bid: box.bid, ask: box.ask, bq: 500, aq: 500, receivedAt: box.now, exchangeAt: box.now - 20 }),
    streamSnapshotOf: () => ({ available: true, bid: box.bid, ask: box.ask, ageMs: 100, asOf: box.now - 100 }),
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'XUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 25 }] }];
        if (ep === '/fapi/v3/positionRisk') return box.qty ? [{ symbol: 'XUSDT', positionSide: 'BOTH', positionAmt: String(box.qty) }] : [];
        if (ep === '/fapi/v1/leverage') return { symbol: params.symbol, leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order') { box.orders.push(params); box.qty = Number(params.quantity); return { symbol: params.symbol, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: String(box.ask) }; }
        if (ep === '/fapi/v1/klines') return [];
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 77 }; }, async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  return { sp, box };
}
const cand = () => ({ sym: 'XUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'STANDARD', px: 100, stopPct: 0.02, targetPct: 0.04, stopPx: 98, targetPx: 104, entryReasonTr: 'JEV Komutan • test' });
const approve = (sp, uRow = {}) => sp._test.executeApprovedEntry({ sym: 'XUSDT', uRow, cand: cand(), signalClosedAt: null, jev: { decision: 'APPROVE', confidence: 0.5 }, evInfo: { p1R: 0.56, evR: 0.2, confidence: 0.5 }, levWant: 10 });

test('R2544.292 sürüm etiketi ve varsayılan: geri çekilme KAPALI (0), dosya yoksa da 0', () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.295-SPARTACUS');
  assert.equal(DEFAULT_CFG.geriCekilmeR, 0);
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r292-yok-'));
  assert.equal(readConfig(root).geriCekilmeR, 0);
});

test('R2544.292 R292 öncesi dosyadaki 0,25 okunurken 0 olur; başka hiçbir ayar değişmez', () => {
  const root = eskiKok();
  const c = readConfig(root);
  assert.equal(c.geriCekilmeR, 0);
  assert.equal(c.manageEverySec, 10);
  for (const k of Object.keys(ESKI)) if (!['geriCekilmeR', 'manageEverySec'].includes(k)) assert.deepEqual(c[k], ESKI[k], `${k} aynı kalmalı`);
});

test('R2544.292 kurulumdan sonraki ilk açılış dosyayı 0 + işaretle bir kez yazar; CANLI/TEST, marj, kaldıraç, liveAt aynen kalır', () => {
  const root = eskiKok();
  assert.equal(ham(root).geriCekilmeR, 0.25);
  harness(root);
  const f = ham(root);
  assert.equal(f.geriCekilmeR, 0); assert.equal(f.geriCekilme292, true);
  assert.equal(f.manageEverySec, 10);
  for (const k of Object.keys(ESKI)) if (!['geriCekilmeR', 'manageEverySec'].includes(k)) assert.deepEqual(f[k], ESKI[k], `${k} diskte aynı kalmalı`);
  // ikinci açılış dosyayı yeniden yazmaz (içerik aynı)
  const once = fs.readFileSync(path.join(root, 'config', 'spartacus.json'), 'utf8');
  harness(root);
  assert.equal(fs.readFileSync(path.join(root, 'config', 'spartacus.json'), 'utf8'), once);
});

test('R2544.292 CANLI açıkken kurulsa da göç CANLI anahtarını ve zarar sınırı başlangıcını (liveAt) değiştirmez', () => {
  const root = eskiKok({ live: true, test: false, liveAt: '2026-12-09T11:38:43.026Z', lossHitAt: null });
  harness(root);
  const f = ham(root);
  assert.equal(f.live, true); assert.equal(f.liveAt, '2026-12-09T11:38:43.026Z'); assert.equal(f.lossHitAt, null);
  assert.equal(f.marginQuote, 20); assert.equal(f.geriCekilmeR, 0);
});

test('R2544.292 ayar dosyası yoksa açılış dosya oluşturmaz (kurulum/yeni PC davranışı değişmez)', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r292-bos-'));
  harness(root);
  assert.equal(fs.existsSync(path.join(root, 'config', 'spartacus.json')), false);
});

test('R2544.292 göçten sonra JEV onayı → emir HEMEN gider; geri çekilme bekleyeni ve yeni karne satırı yok', async () => {
  const root = eskiKok({ test: true });
  const { sp, box } = harness(root);
  await approve(sp);
  assert.ok(box.orders.length >= 1, 'onaydan hemen sonra emir');
  assert.equal(sp._test.geriCekilme.pending.size, 0);
  assert.equal(sp._test.geriCekilme.karne.length, 0);
  assert.equal(sp.status().geriCekilme.ayar.kR, 0);
});

test('R2544.292 bilinçli yeniden açma yalnız dosyadan mümkün: işaretli dosyada yazılan değer korunur; Office/APK uç noktası bu ayarı kabul etmez', () => {
  const root = eskiKok();
  harness(root);
  assert.equal(writeConfig(root, { geriCekilmeR: 0.2 }).geriCekilmeR, 0.2, 'işaret varken elle yazılan değer korunur');
  const server = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const allow = server.match(/const allow=\[('enabled'[^\]]*)\];\s*\n\s*const p=body&&typeof body==='object'\?Object\.fromEntries/);
  assert.ok(allow, 'SPARTACUS izinli ayar listesi bulundu');
  assert.doesNotMatch(allow[1], /geriCekilme/);
});

test('R2544.292 Office: kart ayar 0 iken KAPALI yazar; hikâye metni hemen giriş der', () => {
  const html = fs.readFileSync(path.join(__dirname, '..', 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(html, /const gcAcik=Number\(sp\.geriCekilme\?\.ayar\?\.kR\)>0;/);
  assert.match(html, /role:gcAcik\?'Kovalama yok: 0,2R daha iyi fiyat':'KAPALI — onaydan sonra hemen giriş \(R2544\.292\)'/);
  assert.match(html, /cls:!gcAcik\?'idle':/);
  assert.match(html, /JEV onaylayınca emri hemen gönderir \(geri çekilme beklemesi kapalı\)/);
});
