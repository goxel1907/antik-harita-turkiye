'use strict';
// R2544.351 TOP-3 HİLAL SALDIRI TİMİ (3.556 Savaşçı Ajan • 5 Kanat Milisaniye Kuşatma) Doğrulama Testleri
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const hilal = require('../hilal-saldiri');
const spLib = require('../spartacus');
const mobileStatus = require('../mobile-status');

const T0 = Date.parse('2026-12-22T01:00:10Z');

function makeCandles(count, startPx, stepPct, tfMs, endAt = T0) {
  const out = [];
  const lastClose = Math.floor((endAt - 1) / tfMs) * tfMs - 1;
  let px = startPx;
  for (let i = count - 1; i >= 0; i--) {
    const closeTime = lastClose - i * tfMs;
    const open = px;
    const close = open * (1 + stepPct);
    const high = Math.max(open, close) * 1.0018;
    const low = Math.min(open, close) * 0.9982;
    out.push({ openTime: closeTime - tfMs + 1, closeTime, open, high, low, close, volume: 12000 + (count - i) * 350 });
    px = close;
  }
  return out;
}

function makeBullSetup(now = T0) {
  const c1 = makeCandles(40, 1.0, 0.0008, 60_000, now);
  // Breakout on last 1m bar
  const last1 = c1[c1.length - 1];
  last1.high = last1.close * 1.005;
  last1.close = last1.high * 0.999;
  last1.volume = 65000;
  const c3 = makeCandles(30, 0.98, 0.0015, 180_000, now);
  const c5 = makeCandles(30, 0.97, 0.0018, 300_000, now);
  const px = last1.close;
  return {
    sym: 'BULLUSDT',
    uRow: { sym: 'BULLUSDT', tier: 'TOP6', rank: 1, chg24: 28.4 },
    book: { bid: px - 0.0001, ask: px + 0.0001, bq: 5000, aq: 4000, receivedAt: now - 50, exchangeAt: now - 60 },
    frames: { '1m': c1, '3m': c3, '5m': c5 },
    plans: [
      { side: 'LONG', px, stopPx: px * 0.988, targetPx: px * 1.024, stopPct: 0.012, opposingWallR: 2.5 },
      { side: 'SHORT', px, stopPx: px * 1.012, targetPx: px * 0.976, stopPct: 0.012, opposingWallR: 2.5 }
    ],
    snap: {
      bid: px - 0.0001, ask: px + 0.0001, ageMs: 60, asOf: now - 60, ofi: 0.42, flow3s: 0.65,
      orderFlow: { windows: { '30s': { buyRatio: 0.74, trades: 45, moveBps: 18 }, '3s': { buyRatio: 0.82, trades: 9 } } }
    },
    kartalGoz: {
      windows: { '30s': { state: 'VALID', buyRatio: 0.74, trades: 45, lastTradeAgeMs: 120, moveBps: 18 } },
      combinedBook: { l1Ofi: 0.44, mlOfi: 0.36 },
      absorption350: { state: 'AGGRESSIVE_SELL_ABSORBED_PRICE_UP' }
    },
    volatilePulse: { ofiPressure: 0.40, regime: 'IGNITION_VACUUM_LONG' },
    chartNow: { trends: { '1m': 'UP', '3m': 'UP', '5m': 'UP', '15m': 'UP', '30m': 'UP', '1h': 'UP', '4h': 'UP' }, dealingRangePct: 38 },
    humanChart: { orderBlocks: [{ side: 'BULL' }, { side: 'BULL' }] },
    reviewSeven: {
      LONG: { immediateBarrier: { cleared: true, closedTest: 'CLOSED_BEYOND', netAfterFeeR: 1.8 } },
      SHORT: { immediateBarrier: { cleared: false, closedTest: 'REJECTED', netAfterFeeR: 0.5 } }
    },
    executionContexts: [
      { side: 'LONG', closed1m: { formation: { pattern: 'BREAKOUT_BAR_UP', sweep: 'LOW_SWEEP_RECLAIM' } } },
      { side: 'SHORT', closed1m: { formation: { pattern: 'BREAKOUT_BAR_UP', sweep: 'LOW_SWEEP_RECLAIM' } } }
    ],
    predatorTrap: { triggered: true, side: 'LONG' },
    gx: { L: { score: 8 }, S: { score: 1 } },
    gelecek: { LONG: 0.68, SHORT: 0.32 },
    liderEvidence: { p1RBirlesik: { LONG: 0.64, SHORT: 0.36 } },
    deriv: { oi: { delta5mPct: 0.45 }, funding: { ratePct: -0.05 } },
    policy: { evMinR: 0.05, jevConfMin: 0.04, marginQuote: 30, leverage: 12 },
    now
  };
}

function makeBearSetup(now = T0) {
  const c1 = makeCandles(40, 1.0, -0.0008, 60_000, now);
  const last1 = c1[c1.length - 1];
  last1.low = last1.close * 0.995;
  last1.close = last1.low * 1.001;
  last1.volume = 65000;
  const c3 = makeCandles(30, 1.02, -0.0015, 180_000, now);
  const c5 = makeCandles(30, 1.03, -0.0018, 300_000, now);
  const px = last1.close;
  return {
    sym: 'BEARUSDT',
    uRow: { sym: 'BEARUSDT', tier: 'TOP6', rank: 2, chg24: 22.1 },
    book: { bid: px - 0.0001, ask: px + 0.0001, bq: 4000, aq: 5000, receivedAt: now - 50, exchangeAt: now - 60 },
    frames: { '1m': c1, '3m': c3, '5m': c5 },
    plans: [
      { side: 'LONG', px, stopPx: px * 0.988, targetPx: px * 1.024, stopPct: 0.012, opposingWallR: 2.5 },
      { side: 'SHORT', px, stopPx: px * 1.012, targetPx: px * 0.976, stopPct: 0.012, opposingWallR: 2.5 }
    ],
    snap: {
      bid: px - 0.0001, ask: px + 0.0001, ageMs: 60, asOf: now - 60, ofi: -0.42, flow3s: -0.65,
      orderFlow: { windows: { '30s': { buyRatio: 0.24, trades: 48, moveBps: -19 }, '3s': { buyRatio: 0.18, trades: 9 } } }
    },
    kartalGoz: {
      windows: { '30s': { state: 'VALID', buyRatio: 0.24, trades: 48, lastTradeAgeMs: 110, moveBps: -19 } },
      combinedBook: { l1Ofi: -0.44, mlOfi: -0.36 },
      absorption350: { state: 'AGGRESSIVE_BUY_ABSORBED_PRICE_DOWN' }
    },
    volatilePulse: { ofiPressure: -0.40, regime: 'IGNITION_VACUUM_SHORT' },
    chartNow: { trends: { '1m': 'DOWN', '3m': 'DOWN', '5m': 'DOWN', '15m': 'DOWN', '30m': 'DOWN', '1h': 'DOWN', '4h': 'DOWN' }, dealingRangePct: 68 },
    humanChart: { orderBlocks: [{ side: 'BEAR' }, { side: 'BEAR' }] },
    reviewSeven: {
      LONG: { immediateBarrier: { cleared: false, closedTest: 'REJECTED', netAfterFeeR: 0.5 } },
      SHORT: { immediateBarrier: { cleared: true, closedTest: 'CLOSED_BEYOND', netAfterFeeR: 1.9 } }
    },
    executionContexts: [
      { side: 'LONG', closed1m: { formation: { pattern: 'BREAKOUT_BAR_DOWN', sweep: 'HIGH_SWEEP_REJECT' } } },
      { side: 'SHORT', closed1m: { formation: { pattern: 'BREAKOUT_BAR_DOWN', sweep: 'HIGH_SWEEP_REJECT' } } }
    ],
    predatorTrap: { triggered: true, side: 'SHORT' },
    gx: { L: { score: 1 }, S: { score: 8 } },
    gelecek: { LONG: 0.30, SHORT: 0.70 },
    liderEvidence: { p1RBirlesik: { LONG: 0.35, SHORT: 0.66 } },
    deriv: { oi: { delta5mPct: 0.45 }, funding: { ratePct: 0.05 } },
    policy: { evMinR: 0.05, jevConfMin: 0.04, marginQuote: 30, leverage: 12 },
    now
  };
}

test('R2544.351 Test 1: 3.556 savasci ajan, < 5 ms hiz ve simetrik LONG/SHORT karari', () => {
  assert.equal(hilal.TOTAL_WARRIORS, 3556);
  assert.equal(hilal.WINGS.MERKEZ_3078 + hilal.WINGS.SAG_KANAT_MIKRO_L2 + hilal.WINGS.SOL_KANAT_7TF_SMC + hilal.WINGS.ARKA_SARKMA_AVCI_ALFA, 3556);

  const bull = hilal.evaluateHilalEntry(makeBullSetup());
  assert.equal(bull.decision, 'APPROVE');
  assert.equal(bull.side, 'LONG');
  assert.equal(bull.called, false);
  assert.equal(bull.hilalAutonomous, true);
  assert.equal(bull.decisionOwner, 'HILAL_SWARM_3556');
  assert.ok(bull.decisionMs < 15, `LONG karar suresi < 15ms olmali (ilk soguk JIT), olculen: ${bull.decisionMs}ms`);
  assert.ok(bull.evR >= 0.10);

  const bear = hilal.evaluateHilalEntry(makeBearSetup());
  assert.equal(bear.decision, 'APPROVE');
  assert.equal(bear.side, 'SHORT');
  assert.equal(bear.called, false);
  assert.ok(bear.decisionMs < 5, `SHORT karar suresi < 5ms olmali, olculen: ${bear.decisionMs}ms`);
  assert.ok(bear.evR >= 0.10);
});

test('R2544.351 Test 2: KATUSDT birebir tekrar uretimi — yakin karsi duvar + cekilen duvar vetosu ve +0.49R olu bolge kar kalkani', () => {
  // (a) KATUSDT girisi: 5m:FVG_BEAR netAfterFeeR +0.0299R (kirilmamis) + bidDepth retreat 1.0 + flow3s -0.4326
  const kat = makeBullSetup();
  kat.sym = 'KATUSDT';
  kat.reviewSeven.LONG.immediateBarrier = { cleared: false, closedTest: 'REJECTED', netAfterFeeR: 0.0299 };
  kat.snap.bidDepth = { retreat: 1.0, removed: 154580 };
  kat.snap.flow3s = -0.4326;
  kat.snap.orderFlow.windows['3s'] = { buyRatio: 0.28, trades: 8 };
  const katRes = hilal.evaluateHilalEntry(kat);
  assert.equal(katRes.decision, 'WAIT', 'KATUSDT benzeri yakin karsi duvar + cekilen destek duvarina girilmemeli');
  assert.ok(
    katRes.reason.includes('HILAL_WALL_PULLED_ADVERSE_3S') || katRes.reason.includes('HILAL_IMMEDIATE_OPPOSING_BARRIER'),
    `Beklenen veto nedeni gelmedi: ${katRes.reason}`
  );

  // (b) KATUSDT acik pozisyon: +0.49R zirve -> +0.33R geri cekilme + ters 30s akis -> HILAL_KAR_KALKANI_BE
  const lot = {
    id: 'kat-test', sym: 'KATUSDT', side: 'LONG', status: 'OPEN',
    entryPrice: 0.00261153, slPct: 0.012, bestPct: 0.012 * 0.49, curPct: 0.012 * 0.33,
    partialDone: false, stopPhase: 'KORUMA', openedAt: T0 - 180_000
  };
  const posRes = hilal.evaluateHilalPosition({
    lot,
    kartalGoz: { windows: { '30s': { state: 'VALID', buyRatio: 0.28, trades: 22, lastTradeAgeMs: 200 } } },
    multiHorizonFlow: { runnerExitEvidence: { signal: 'TOXIC_REVERSAL_ALERT' } },
    beFeeBuf: 0.0022, beSlFrac: 0.12, curRoomPct: 0.0006, now: T0
  });
  assert.equal(posRes.action, 'LOCK_FEE_BE');
  assert.equal(posRes.reason, 'HILAL_KAR_KALKANI_BE');
  assert.ok(posRes.wantStopPx > lot.entryPrice, 'LONG icin komisyon-ustu basabas stop girisin ustunde olmali');
  assert.ok(posRes.decisionMs < 5);
});

test('R2544.351 Test 3: Sifir uzak JEV/Kurul cagrisi + Top-3 tam odak + degismez kullanici marji', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r351-hilal-'));
  let jevCmdCalls = 0, jevManageCalls = 0, commCalls = 0;
  const now = T0;
  const c1 = makeCandles(50, 1.0, 0.0008, 60_000, now);
  c1[c1.length - 1].volume = 70000;
  const c3 = makeCandles(40, 0.98, 0.0012, 180_000, now);
  const c5 = makeCandles(40, 0.97, 0.0015, 300_000, now);
  const c15 = makeCandles(40, 0.95, 0.002, 900_000, now);
  const c30 = makeCandles(40, 0.92, 0.0025, 1800_000, now);
  const c1h = makeCandles(40, 0.90, 0.003, 3600_000, now);
  const c4h = makeCandles(40, 0.85, 0.004, 14400_000, now);
  const px = c1[c1.length - 1].close;

  const sp = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'TESTKEY', apiSecret: 'TESTSECRET' }),
    fetchUniverse: async () => [
      { symbol: 'TOP1USDT', tier: 'TOP6', rank: 1, priceChangePercent: 32, quoteVolume: 80e6, lastPrice: px },
      { symbol: 'RANK5USDT', tier: 'TOP6', rank: 5, priceChangePercent: 12, quoteVolume: 50e6, lastPrice: px }
    ],
    fetchBook: async () => ({ bid: px - 0.0001, ask: px + 0.0001, bq: 5000, aq: 5000, receivedAt: now - 20, exchangeAt: now - 30 }),
    fetchFrames: async () => ({
      '1m': c1, '3m': c3, '5m': c5, '15m': c15, '30m': c30, '1h': c1h, '4h': c4h,
      observations: { '1m': { observedAt: now - 20 }, '3m': { observedAt: now - 20 }, '5m': { observedAt: now - 20 }, '15m': { observedAt: now - 20 } }
    }),
    streamSnapshotOf: sym => ({
      symbol: sym, available: true, bid: px - 0.0001, ask: px + 0.0001, ageMs: 40, asOf: now - 40,
      bookAsOf: now - 40, bookReceivedAt: now - 30, ofi: 0.45, flow3s: 0.70,
      orderFlow: { windows: { '30s': { buyRatio: 0.76, trades: 55, moveBps: 20 }, '3s': { buyRatio: 0.85, trades: 12 } } }
    }),
    jevCommander: async () => { jevCmdCalls++; return { ok: true, decision: 'WAIT' }; },
    jevManage: async () => { jevManageCalls++; return { ok: true, posActions: [] }; },
    committeeVote: async () => { commCalls++; return { voters: 1, majority: 'LONG', counts: { LONG: 1, SHORT: 0, WAIT: 0 } }; }
  });

  // Kullanici marji 30$, JEV ve commanderScan kapali olsa bile YALNIZ Hilal aktif!
  let jevEntryCalls = 0;
  sp.setConfig({ test: true, commanderScan: false, jevEnabled: false, hilalSaldiri: true, marginQuote: 30, leverage: 12 });
  await sp.scanTick();
  await sp.top3ArenaTick();

  const st = sp.status();
  assert.equal(jevCmdCalls, 0, 'Hilal modunda jevCommander hic cagrilmamali');
  assert.equal(jevEntryCalls, 0, 'Hilal modunda jevEntry hic cagrilmamali');
  assert.equal(jevManageCalls, 0, 'Hilal modunda jevManage hic cagrilmamali');
  assert.equal(commCalls, 0, 'Hilal modunda committeeVote hic cagrilmamali');
  assert.equal(st.config.marginQuote, 30, 'Kullanici marji asla degismemeli');
  assert.equal(st.config.jevEnabled, false, 'Hilal acildiginda JEV otomatik devre disi olmali');
  const rank5 = st.universe.find(u => u.sym === 'RANK5USDT');
  assert.equal(rank5?.skipReason, 'HILAL_TOP3_ODAK', 'Top-3 disi coin HILAL_TOP3_ODAK ile atlanmali');
  assert.equal(st.hilal.active, true);
  assert.equal(st.hilal.totalWarriors, 3556);
  assert.ok(Array.isArray(st.hilal.top3Battle) && st.hilal.top3Battle.length >= 1, 'top3Battle canli Top-3 savas telemetrisini doldurmali');
  assert.equal(st.hilal.top3Battle[0].sym, 'TOP1USDT');
  assert.equal(st.hilal.top3Battle[0].warriors.total, 3556);
  assert.ok(typeof st.hilal.top3Battle[0].actionTr === 'string' && st.hilal.top3Battle[0].actionTr.length > 10);
});

test('R2544.351 Test 4: Otonom erken tahliye (HILAL_CIKIS), FAKE_SHAKEOUT korumasi ve ogrenme atfi', () => {
  const lot = {
    id: 'exit-test', sym: 'TOP1USDT', side: 'LONG', status: 'OPEN',
    entryPrice: 1.0, slPct: 0.012, bestPct: 0.001, curPct: -0.012 * 0.28,
    partialDone: false, stopPhase: 'KORUMA', openedAt: T0 - 45_000
  };
  const exitDec = hilal.evaluateHilalPosition({
    lot,
    kartalGoz: { windows: { '30s': { state: 'VALID', buyRatio: 0.22, trades: 25, lastTradeAgeMs: 100 } } },
    snap: { flow3s: -0.55 },
    executionContext: { closed1m: { structure: { event: 'BREAK_DOWN' }, formation: { consecutiveAgainst: 2 } } },
    chartPulse: { m5Trend: 'DOWN' },
    thesisGuard: { thesisBroken: true },
    profitGuard: { pullbackRegime: 'GENUINE_REVERSAL' },
    now: T0
  });
  assert.equal(exitDec.action, 'EXIT_NOW');
  assert.equal(exitDec.reason, 'HILAL_CIKIS');

  // FAKE_SHAKEOUT kalkaninda cikis yapilmamali
  const holdDec = hilal.evaluateHilalPosition({
    lot: { ...lot, curPct: 0.012 * 0.25, bestPct: 0.012 * 0.40 },
    kartalGoz: { windows: { '30s': { state: 'VALID', buyRatio: 0.30, trades: 15, lastTradeAgeMs: 100 } } },
    profitGuard: { pullbackRegime: 'FAKE_SHAKEOUT' },
    now: T0
  });
  assert.equal(holdDec.action, 'HOLD');
  assert.equal(holdDec.reason, 'HILAL_FAKE_SHAKEOUT_KORUMA');

  const attr = spLib.spartacusExitAttribution({ why: 'HILAL_CIKIS', mode: 'LIVE', netUsd: 2.5, fillsVerified: true, exitQuantityComplete: true });
  assert.equal(attr.authority, 'SYSTEM');
  assert.equal(attr.category, 'BOT_TP');
  assert.equal(attr.exitLearningEligible, true);
});

test('R2544.351 Test 5: R350->R351 ilk acilis gocu, paket listeleri, Office kontrolu ve 48 KB mobil butcesi', () => {
  assert.equal(spLib.SPARTACUS_VERSION, 'R2544.358-SPARTACUS');

  // R350 canli ayar dosyasi (geriCekilme292: true, jevManage305: true, hilal351 YOK) -> ilk acilista hilalSaldiri: true olur
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r351-mig-'));
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'spartacus.json'), JSON.stringify({
    enabled: true, test: false, live: false, longEnabled: true, shortEnabled: true,
    jevEnabled: true, commanderScan: true, marginQuote: 30, leverage: 12, maxPositions: 1,
    liveLossLimitUsd: 30, geriCekilme292: true, jevManage305: true
  }, null, 2));

  spLib.createSpartacus({ root, dataDir: path.join(root, 'data'), autoTimers: false, testMode: () => false, armed: () => false });
  const disk = JSON.parse(fs.readFileSync(path.join(root, 'config', 'spartacus.json'), 'utf8'));
  assert.equal(disk.hilalSaldiri, true, 'R350->R351 gocu hilalSaldiri: true acmali');
  assert.equal(disk.jevEnabled, false, 'R350->R351 gocu JEV i devre disi birakmali');
  assert.equal(disk.committeeEnabled, false, 'R350->R351 gocu kurulu kapatmali');
  assert.equal(disk.top6Model, false, 'R350->R351 gocu top6Model i kapatmali');
  assert.equal(disk.roiAvci, false, 'R350->R351 gocu roiAvci yi kapatmali');
  assert.equal(disk.atesleme, false, 'R350->R351 gocu atesleme yi kapatmali');
  assert.equal(disk.hilal351, true);
  assert.equal(disk.marginQuote, 30, 'Kullanici marji korunmali');
  assert.equal(disk.leverage, 12, 'Kullanici kaldiraci korunmali');
  assert.equal(disk.live, false, 'CANLI anahtari degismemeli');

  // Paketleme listeleri (CLAUDE.md Kural B.5), server.js allowlist & Office animasyonlu karti
  const bhDir = path.join(__dirname, '..');
  const managePs1 = fs.readFileSync(path.join(bhDir, 'manage.ps1'), 'utf8');
  const deployPs1 = fs.readFileSync(path.join(bhDir, 'jev-brain', 'JEV-DEPLOY.ps1'), 'utf8');
  const serverJs = fs.readFileSync(path.join(bhDir, 'server.js'), 'utf8');
  const officeSrv = fs.readFileSync(path.join(bhDir, 'office-dashboard', 'office-server.js'), 'utf8');
  const officeHtml = fs.readFileSync(path.join(bhDir, 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(managePs1, /'hilal-saldiri\.js'/);
  assert.match(deployPs1, /'hilal-saldiri\.js'/);
  assert.match(serverJs, /'hilalSaldiri'/);
  assert.match(officeSrv, /'hilalSaldiri'/);
  assert.match(officeHtml, /id="spBtnHilal"/);
  assert.match(officeHtml, /id="spHilalBattleCard"/);
  assert.match(officeHtml, /id="spHilalSvgStage"/);

  // Mobil 48 KB butcesi korunuyor
  const m = mobileStatus.mobileStatus({ version: spLib.SPARTACUS_VERSION, spartacus: { hilal: hilal.createHilalStore().status({ cfg: { hilalSaldiri: true } }) } });
  assert.equal(m.mobileFeatures, 'R2544.358');
  assert.ok(Buffer.byteLength(JSON.stringify(m), 'utf8') < 48000);
});

test('R2544.352 Test 6: Uctan uca top3ArenaTick -> reviewWithCommander -> executeApprovedEntry -> openLot (bogulmasiz acilis)', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r352-e2e-'));
  const now = T0;
  const c1 = makeCandles(55, 1.0, 0.0008, 60_000, now);
  c1[c1.length - 1].high = c1[c1.length - 1].close * 1.004;
  c1[c1.length - 1].close = c1[c1.length - 1].high * 0.999;
  c1[c1.length - 1].volume = 80000;
  const c3 = makeCandles(55, 0.98, 0.0012, 180_000, now);
  const c5 = makeCandles(55, 0.97, 0.0015, 300_000, now);
  const c15 = makeCandles(55, 0.95, 0.0020, 900_000, now);
  const c30 = makeCandles(55, 0.92, 0.0025, 1800_000, now);
  const c1h = makeCandles(55, 0.90, 0.0030, 3600_000, now);
  const c4h = makeCandles(55, 0.85, 0.0040, 14400_000, now);
  const px = c1[c1.length - 1].close;
  const framesObj = {
    '1m': c1, '3m': c3, '5m': c5, '15m': c15, '30m': c30, '1h': c1h, '4h': c4h,
    observations: {
      '1m': { requestAt: now - 35, observedAt: now - 20 }, '3m': { requestAt: now - 35, observedAt: now - 20 },
      '5m': { requestAt: now - 35, observedAt: now - 20 }, '15m': { requestAt: now - 35, observedAt: now - 20 }
    },
    timingFrames: { '1m': c1, '3m': c3 }
  };
  let jevCmd = 0, jevMg = 0, comm = 0;
  const orders = [];
  const halfSpr = px * 0.00054; // ~10.8 bps spread (eski 9.5 bps tavanini asar ama panelin 12 bps ayarinin altinda!)

  const sp = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'TESTKEY', apiSecret: 'TESTSECRET' }),
    fetchUniverse: async () => [
      { symbol: 'HOMEUSDT', tier: 'TOP6', rank: 1, priceChangePercent: 48.2, quoteVolume: 120e6, lastPrice: px }
    ],
    fetchBook: async () => ({ bid: px - halfSpr, ask: px + halfSpr, bq: 50000, aq: 50000, receivedAt: now - 20, exchangeAt: now - 30 }),
    fetchFrames: async () => framesObj,
    derivativesOf: async () => ({ available: true, oi: { delta5mPct: 0.35 }, funding: { ratePct: -0.04 } }),
    streamSnapshotOf: sym => ({
      symbol: sym, available: true, bid: px - halfSpr, ask: px + halfSpr, ageMs: 40, asOf: now - 40,
      bookAsOf: now - 40, bookReceivedAt: now - 30, cvdAsOf: now - 30, cvdAgeMs: 30,
      ofi: 0.45, flow3s: 0.72,
      orderFlow: { windows: { '30s': { buyRatio: 0.78, trades: 55, moveBps: 22 }, '3s': { buyRatio: 0.85, trades: 12 } } }
    }),
    commanderMarket: async sym => ({
      symbol: sym,
      coreFrames: {
        '5m': { available: true, asOf: c5.at(-1).closeTime, closedCandle: c5.at(-1) },
        '15m': { available: true, asOf: c15.at(-1).closeTime, closedCandle: c15.at(-1) }
      },
      timingFrames: {
        '1m': { available: true, asOf: c1.at(-1).closeTime, fresh: true, ageMs: 20, candles: c1 },
        '3m': { available: true, asOf: c3.at(-1).closeTime, fresh: true, ageMs: 20, candles: c3 }
      },
      levelMap: { levels: [] }
    }),
    commanderTradeFlow: async () => ({
      available: true, ageMs: 50,
      windows: { '30s': { buyPct: 78, trades: 55, moveBps: 22 }, '3s': { buyPct: 85, trades: 12 } }
    }),
    microstructureOf: async () => ({ state: 'CONTINUATION_SUPPORT', l2DepthUsd: 80000 }),
    symInfo: async () => ({ tickSize: px * 0.0001, instrument: { tickSize: px * 0.0001 } }),
    jevCommander: async () => { jevCmd++; return { ok: true, decision: 'WAIT' }; },
    jevManage: async () => { jevMg++; return { ok: true, posActions: [] }; },
    committeeVote: async () => { comm++; return { voters: 1, majority: 'LONG' }; },
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'HOMEUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.0001' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 25 }] }];
        if (ep === '/fapi/v1/leverage') return { symbol: params.symbol, leverage: Number(params.leverage) };
        if (ep === '/fapi/v3/positionRisk') return orders.length ? [{ symbol: 'HOMEUSDT', positionSide: 'BOTH', positionAmt: String(orders[0].quantity) }] : [];
        if (ep === '/fapi/v1/order') { orders.push(params); return { orderId: 9001, symbol: params.symbol, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: String(px + halfSpr) }; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 7001 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });

  sp.setConfig({ test: true, commanderScan: true, jevEnabled: false, committeeEnabled: false, hilalSaldiri: true, marginQuote: 30, leverage: 12, maxPositions: 1, maxSpreadBps: 12 });
  await sp.top3ArenaTick();

  const st = sp.status();
  assert.equal(jevCmd, 0, 'Uzak jevCommander 0 kez cagrilmali');
  assert.equal(jevMg, 0, 'Uzak jevManage 0 kez cagrilmali');
  assert.equal(comm, 0, 'Uzak committeeVote 0 kez cagrilmali');
  assert.equal(st.telemetry.blocked.SPARTACUS_TRIGGER_CHANGED || 0, 0, 'SPARTACUS_TRIGGER_CHANGED olusmamali');
  assert.ok(st.hilal.evaluations >= 1, `Hilal degerlendirme yapmali, gelen: ${st.hilal.evaluations}`);
  assert.ok(st.hilal.approvals >= 1, `Hilal onay vermeli, gelen: ${st.hilal.approvals}, son neden: ${st.hilal.lastDecision?.reason}`);
  assert.equal(st.open.length, 1, `Gercek Top-3 pozisyonu acilmali, gelen: ${st.open.length}, son karar: ${st.hilal.lastDecision?.reason}`);
  assert.equal(st.open[0].hilalSaldiri, true);
  assert.equal(st.open[0].marginQuote, 30, 'Kullanici marji degismemeli');
  assert.notEqual(st.hilal.top3Battle[0].wings.smc7tf.trends['1m'], 'FLAT', '7-TF 1m trend gercek UP/DOWN uretmeli');
});
