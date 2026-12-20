'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createSpartacus, writeConfig, normalizeConfig, DEFAULT_CFG,
  buildTop3ArenaPlans, evaluateTop3ArenaSignal, computeTop3MaxSafeLeverage,
  SPARTACUS_VERSION
} = require('../spartacus');
const { marketPacket } = require('../jev-market-packet');
const engine = require('../engine');

function makeCandles(now, ms, count = 64, start = 100, step = 0.05, wick = 0.25) {
  return Array.from({ length: count }, (_, i) => {
    const ot = Math.floor(now / ms) * ms - (count - i) * ms;
    const mid = start + i * step;
    return {
      openTime: ot,
      closeTime: ot + ms - 1,
      open: mid - step * 0.3,
      high: mid + wick,
      low: mid - wick,
      close: mid,
      volume: 2000,
      quoteVolume: 200000,
      takerBuyQuote: 120000
    };
  });
}

test('R2544.257 (1) retires TOP3_IGNITION_BREAKOUT chase by default, enforces SMART_LIMIT on Top-3, and raises min stop to 0.68%', async () => {
  assert.equal(DEFAULT_CFG.top3IgnitionEnabled, false);
  assert.equal(normalizeConfig({}).top3IgnitionEnabled, false);
  assert.equal(normalizeConfig({ top3IgnitionEnabled: true }).top3IgnitionEnabled, true);

  let now = Date.parse('2026-12-06T12:30:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r257-retire-ign-'));
  writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, entryMode: 'MARKET', marginQuote: 15, leverage: 15 });

  // Evaluate pure ignition spike WITH cfg (default top3IgnitionEnabled=false): MUST NOT chase!
  const k15 = makeCandles(now, 900000, 64, 100, 0.10, 0.35);
  const pxNow = k15.at(-1).close;
  const k5 = makeCandles(now, 300000, 64, pxNow - 63 * 0.05, 0.05, 0.30);
  const k1 = makeCandles(now, 60000, 30, pxNow - 29 * 0.02, 0.02, 0.45);
  const frames = { '1m': k1, '5m': k5, '15m': k15, '1h': makeCandles(now, 3600000, 64, 90, 0.15, 0.50), '4h': makeCandles(now, 14400000, 64, 80, 0.20, 0.80) };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));

  const ignBlocked = evaluateTop3ArenaSignal({
    sym: 'POWERUSDT',
    uRow: { rank: 2, chg24: 55.2 },
    snap: {
      available: true, ageMs: 100, bid: pxNow, ask: pxNow * 1.0002,
      orderFlow: { windows: { '30s': { buyRatio: 0.72, sellRatio: 0.28, priceMoveBps: 28, trades: 90 } }, tradeClock: { fast: { buyRatio: 0.74, priceMoveBps: 14 }, noiseBps20: 5, intensityRatio: 2.1 } }
    },
    deriv: { oi: { delta5mPct: 0.60 } },
    cfg: normalizeConfig({}),
    now
  });
  assert.equal(ignBlocked.triggered, false);
  assert.match(ignBlocked.summaryTr, /kovalaması kapalı/);

  let jevCalls = 0, placedType = null, snapMode = 'IGNITION_ONLY';
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'POWERUSDT', tier: 'TOP6', rank: 2, quoteVolume: 120e6, priceChangePercent: 55.2, highPrice: pxNow * 1.05, lowPrice: pxNow * 0.65 }],
    fetchFrames: async () => frames,
    fetchBook: async () => ({ bid: pxNow, ask: pxNow * 1.0002, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 50 }),
    streamSnapshotOf: () => snapMode === 'IGNITION_ONLY'
      ? {
          available: true, ageMs: 100, bid: pxNow, ask: pxNow * 1.0002,
          orderFlow: { windows: { '30s': { buyRatio: 0.72, sellRatio: 0.28, priceMoveBps: 28, trades: 90 } }, tradeClock: { fast: { buyRatio: 0.74, priceMoveBps: 14 }, noiseBps20: 5, intensityRatio: 2.1 } }
        }
      : {
          available: true, ageMs: 100, bid: pxNow, ask: pxNow * 1.0002,
          orderFlow: { windows: { '30s': { buyRatio: 0.64, sellRatio: 0.36, priceMoveBps: 9, trades: 60 } }, tradeClock: { fast: { buyRatio: 0.64, priceMoveBps: 4 }, noiseBps20: 5, intensityRatio: 1.4 } },
          observedLiquidations: { longLiquidatedQuote: 9000, shortLiquidatedQuote: 0 },
          depthDynamics: { absorption: { available: true, type: 'SELL_AGGRESSION_ABSORBED_AT_BID' } }
        },
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.5 } }),
    microstructureOf: async () => ({ available: true, state: 'NEUTRAL', l2DepthUsd: 50000 }),
    commanderTradeFlow: async (_s, t) => ({
      available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, lastTradeAt: t - 50,
      windows: { '30s': { buyQuote: 30000, sellQuote: 15000, deltaQuote: 15000, buyPct: 66.7, trades: 90 }, '120s': { buyQuote: 70000, sellQuote: 40000, deltaQuote: 30000, buyPct: 63.6, trades: 210 } }
    }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analyses, timingFrames: { '1m': analyses['1m'] }, livePrice: pxNow, microstructure: { available: true, bid: pxNow, ask: pxNow * 1.0002, bq: 5000, aq: 5000, receivedAt: now, exchangeAt: now - 50 } }),
    jevCommander: async () => { jevCalls++; return { ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.62, confidence: 0.55, reason: 'LIQUIDITY' }; },
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'POWERUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 20 }] }];
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') return { leverage: Number(params.leverage) };
        if (ep === '/fapi/v1/order') { placedType = params.type; return { symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: String(pxNow), clientOrderId: params.newClientOrderId }; }
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 901 }; }
    }
  });

  // First tick with pure IGNITION spike -> must NOT trigger or call JEV!
  const t1 = await sp.top3ArenaTick();
  assert.equal(t1.dispatched, null);
  assert.equal(jevCalls, 0);

  // Switch to structural LIQ_SWEEP_REVERSAL -> triggers and MUST place SMART_LIMIT (LIMIT/IOC) even when entryMode='MARKET'
  snapMode = 'SWEEP';
  const t2 = await sp.top3ArenaTick();
  assert.equal(t2.dispatched, 'POWERUSDT');
  assert.equal(jevCalls, 1);
  assert.equal(placedType, 'LIMIT', 'Top-3 entries must always use spread-capped SMART_LIMIT even when panel entryMode=MARKET');

  // Verify 0.68% minimum stop floor on Top-3 ultra-tight 1m candles (no more 0.45% AVAAI-style noise stops!)
  const ultraTight1m = makeCandles(now, 60000, 30, 100, 0, 0.15);
  const floorPlans = buildTop3ArenaPlans({
    sym: 'AVAAIUSDT', frames: { '1m': ultraTight1m, '5m': k5, '15m': k15 },
    book: { bid: 99.99, ask: 100.01, bq: 500, aq: 500 },
    cfg: normalizeConfig({ ...DEFAULT_CFG, leverage: 15 }),
    uRow: { rank: 3, chg24: 45, highPrice: 105, lowPrice: 70 },
    now
  });
  assert.ok(floorPlans.length >= 1);
  assert.ok(floorPlans[0].stopPct >= 0.012, 'Top-3 min stop floor must be >= 1.20%, got ' + floorPlans[0].stopPct);
  assert.ok(computeTop3MaxSafeLeverage(0.012) >= 17);
});

test('R2544.257 (2) seeds recent STOPs on startup and enforces 45m / 90m anti-chop cooldown (TESTERE_SOGUMA)', async () => {
  let now = Date.parse('2026-12-06T12:30:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r257-chop-'));
  writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, marginQuote: 15, leverage: 15, cooldownMin: 15 });

  // Seed 2 STOPs on STRKUSDT within 90 minutes before process startup
  // At initial T0: s1=-35m, s2=-20m -> 2 stops within 90m -> 45m chop cooldown.
  const spDir = path.join(root, 'data', 'spartacus');
  fs.mkdirSync(spDir, { recursive: true });
  const seededLessons = [
    { id: 's1', mode: 'TEST', sym: 'STRKUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', why: 'STOP', fillsVerified: true, netUsd: -2.0, rMultiple: -1.0, exitAt: new Date(now - 35 * 60e3).toISOString() },
    { id: 's2', mode: 'TEST', sym: 'STRKUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', why: 'STOP', fillsVerified: true, netUsd: -2.0, rMultiple: -1.0, exitAt: new Date(now - 20 * 60e3).toISOString() }
  ];
  fs.writeFileSync(path.join(spDir, 'spartacus-lessons.json'), JSON.stringify(seededLessons));

  const frames = {
    '1m': makeCandles(now, 60000, 30, 100, 0.02, 0.45),
    '5m': makeCandles(now, 300000, 64, 100, 0.05, 0.35),
    '15m': makeCandles(now, 900000, 64, 100, 0.08, 0.40),
    '1h': makeCandles(now, 3600000, 64, 90, 0.15, 0.6),
    '4h': makeCandles(now, 14400000, 64, 80, 0.25, 0.9)
  };
  let jevCalls = 0;
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'STRKUSDT', tier: 'TOP6', rank: 1, quoteVolume: 200e6, priceChangePercent: 60 }],
    fetchFrames: async () => frames,
    fetchBook: async () => ({ bid: 103.5, ask: 103.52, bq: 500, aq: 500, receivedAt: now, exchangeAt: now - 50 }),
    streamSnapshotOf: () => ({
      available: true, ageMs: 100, bid: 103.5, ask: 103.52,
      orderFlow: { windows: { '30s': { buyRatio: 0.64, sellRatio: 0.36, priceMoveBps: 8, trades: 80 } } },
      observedLiquidations: { longLiquidatedQuote: 12000, shortLiquidatedQuote: 0 },
      depthDynamics: { absorption: { available: true, type: 'SELL_AGGRESSION_ABSORBED_AT_BID' } }
    }),
    jevCommander: async () => { jevCalls++; return { ok: true, decision: 'WAIT' }; }
  });

  // R2544.271 (kullanıcı 07.12 "top 3'te kaldır komple"): Top-3 satırı/girişi testere kilidiyle DURMAZ; Top-3 dışı giriş kilitli kalır.
  await sp.scanTick();
  assert.notEqual(sp.status().universe[0].skipReason, 'TESTERE_SOGUMA');
  assert.equal(sp.status().telemetry.chopCooldownSkips, 0);

  const oppBlocked = await sp.openLot({ cand: { sym: 'STRKUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', px: 103.5, stopPct: 0.015, targetPct: 0.06 }, book: { bid: 103.5, ask: 103.52, bq: 500, aq: 500 } });
  assert.equal(oppBlocked.ok, false);
  assert.equal(oppBlocked.reason, 'SPARTACUS_CHOP_COOLDOWN', 'Top-3 dışı hatta kilit sürer');
  const top3Open = await sp.openLot({ cand: { sym: 'STRKUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true, px: 103.5, stopPct: 0.015, targetPct: 0.06 }, book: { bid: 103.5, ask: 103.52, bq: 500, aq: 500 } });
  assert.notEqual(top3Open.reason, 'SPARTACUS_CHOP_COOLDOWN', 'R2544.271: Top-3 kilitsiz');
  void jevCalls;

  // Record a 3rd STOP at T0+20m -> at T0+75m: s1 age=110m (<=120m), s2 age=95m (<=120m), s3 age=55m (>45m, <=90m) => 3 stops in 120m triggers 90m lock!
  now += 20 * 60e3;
  await sp._test.finalize({
    id: 'sp3rdstop0001', sym: 'STRKUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', mode: 'TEST',
    qty: 10, origQty: 10, entryPrice: 100, stopPx: 101.5, slPct: 0.015, leverage: 10, marginQuote: 15,
    openedAt: now - 120000, tickSize: 0.01, lotStep: 1
  }, 'STOP');
  assert.equal(sp._test.stopHistoryBySym.get('STRKUSDT').length, 3);

  now += 55 * 60e3; // 55 min after 3rd stop (>45m, <90m): MUST still be locked for 90m!
  const thirdLock = await sp.openLot({ cand: { sym: 'STRKUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', px: 103.5, stopPct: 0.015, targetPct: 0.06 }, book: { bid: 103.5, ask: 103.52, bq: 500, aq: 500 } });
  assert.equal(thirdLock.reason, 'SPARTACUS_CHOP_COOLDOWN', 'Top-3 dışı: 3 stop sonrası kilit sürer');
});

test('R2544.257 (3 & 4) tightens +0.60R YARI_KORUMA (-0.14R) / +0.66R BASABAS, clamps markPrice & closes profit on -2021', async () => {
  let now = Date.parse('2026-12-06T12:35:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r257-stopmove-'));
  writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, jevEnabled: false, marginQuote: 15, leverage: 15, erkenKismi: false }); // R2544.327: eski yol

  let lastStopSent = null, stopBehavior = 'OK', closeOrders = 0, bookBid = 100.20, posAmtMock = '10';
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchBook: async sym => ({ symbol:sym, receivedAt:now, exchangeAt:now, bid: bookBid, ask: bookBid + 0.02, bq: 500, aq: 500 }),
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/order') { closeOrders++; posAmtMock = '0'; return { orderId: 8001, symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: '100.40', clientOrderId: params.newClientOrderId }; }
        if (ep === '/fapi/v1/userTrades') return [{ time: now, side: 'SELL', qty: '10', price: '100.40', realizedPnl: '4.0', commission: '0.1' }];
        if (ep === '/fapi/v3/positionRisk') return posAmtMock === '0' ? [] : [{ symbol: 'STRKUSDT', positionAmt: posAmtMock, positionSide: 'BOTH', markPrice: String(bookBid) }];
        return [];
      },
      async placeRunnerStop(args) {
        if (stopBehavior === 'REJECT_2021') {
          return { ok: false, requestSent: false, reason: 'BINANCE_HTTP_400', exchangeError: { code: -2021, msg: 'Order would immediately trigger.' } };
        }
        lastStopSent = args.triggerPrice;
        return { ok: true, algoId: 601 };
      },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });

  // Case A: +0.62R MFE tightens YARI_KORUMA from -0.30R to -0.14R, and +0.67R unlocks BASABAS
  const lotT3 = {
    id: 'spTop3YK0001', sym: 'STRKUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    mode: 'TEST', qty: 10, origQty: 10, entryPrice: 100.0, curPx: 100.20, curPct: 0.0020, bestPct: 0.0062, worstPct: 0,
    slPct: 0.01, stopPx: 99.70, initialStopPx: 99.00, targetPx: 104.0, stopAlgoId: 500,
    stopPhase: 'YARI_KORUMA', stopMoves: 1, lastMoveAt: 0, leverage: 15, marginQuote: 15, tickSize: 0.01, lotStep: 1, hedge: false, openedAt: now - 30000, status: 'OPEN'
  };
  sp._test.lots.set(lotT3.id, lotT3);
  await sp.manageTick();
  assert.equal(lotT3.stopPhase, 'YARI_KORUMA');
  assert.equal(lotT3.stopPx, 99.86, '+0.62R must ratchet Top-3 YARI_KORUMA from -0.30R (99.70) to -0.14R (99.86)');

  lotT3.bestPct = 0.0067; // +0.67R >= TOP3_TRAIL.beAtR (0.66)
  bookBid = 100.40;
  lotT3.curPct = 0.0040;
  lotT3.curPx = 100.40;
  lotT3.lastMoveAt = 0;
  await sp.manageTick();
  assert.equal(lotT3.stopPhase, 'BASABAS', '+0.67R on Top-3 must lock BASABAS instead of waiting for +0.75R');
  assert.ok(lotT3.stopPx > 100.20);

  // Case B: Mark-price clamp prevents -2021 when curPx leads markPrice
  lotT3.bestPct = 0.018; lotT3.curPct = 0.014; lotT3.curPx = 101.40;
  lotT3.liquidation = { available: true, observedAt: now - 2000, markPrice: 100.45, positionAmt: 10 };
  const clampedRes = await sp._test.moveStop(lotT3, 100.70, 'IZ_SUREN', 'KAR_TAKIP');
  assert.equal(clampedRes.ok, true);
  assert.ok(lastStopSent <= 100.45 * (1 - 0.0006), 'stopPx must clamp safely below observed markPrice');
  assert.equal(sp.status().telemetry.stopMoveMarkClamps, 1);

  // Case C: -2021 on sub-entry stop with live algo keeps lastError clean
  stopBehavior = 'REJECT_2021';
  const subRes = await sp._test.moveStop({
    id: 'spSub01', sym: 'STRKUSDT', side: 'LONG', status: 'OPEN', entryPrice: 100.0, curPx: 100.3, stopPx: 99.0, slPct: 0.01,
    qty: 10, tickSize: 0.01, hedge: false, stopAlgoId: 123, openedAt: now - 5000
  }, 99.85, 'YARI_KORUMA', 'KAR_TAKIP');
  assert.equal(subRes.ok, false);
  assert.equal(subRes.reason, 'STOP_IMMEDIATE_TRIGGER_SKIPPED');
  assert.equal(sp.status().lastError, null, '-2021 skip on active stop must not pollute lastError with BINANCE_HTTP_400');

  // Case D: -2021 on a profit stop (> entry + fee buffer) immediately closes lot as KAR_STOPU
  lotT3.liquidation = { available: true, observedAt: now - 1000, markPrice: 101.20, positionAmt: 10 };
  const profitCloseRes = await sp._test.moveStop(lotT3, 100.50, 'IZ_SUREN', 'KAR_TAKIP');
  assert.equal(profitCloseRes.ok, true);
  assert.equal(profitCloseRes.closedImmediate, true);
  assert.equal(closeOrders, 1);
  assert.equal(sp.status().telemetry.stopImmediateCloses, 1);
  assert.equal(sp.status().lastError, null);
});

test('R2544.257 (5) version identity and root deploy script byte-parity', () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.345-SPARTACUS');
  const rootDir = path.join(__dirname, '..');
  let outerRoot = rootDir;
  while (!fs.existsSync(path.join(outerRoot, 'JEV-DEPLOY.ps1')) && path.dirname(outerRoot) !== outerRoot) outerRoot = path.dirname(outerRoot);
  assert.match(fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8'), /const RUNTIME_RELEASE='R2544\.345';/);
  assert.match(fs.readFileSync(path.join(rootDir, 'office-dashboard', 'office-server.js'), 'utf8'), /2\.5\.295-R2544\.345-JEV-Brain/);
  assert.match(fs.readFileSync(path.join(rootDir, 'mobile-status.js'), 'utf8'), /mobileFeatures='R2544\.345'/);
  const html = fs.readFileSync(path.join(rootDir, 'office-dashboard', 'public', 'office.html'), 'utf8');
  assert.match(html, /TESTERE_SOGUMA/);
  assert.match(html, /\+0\.50R\/\+0\.66R/);
  for (const name of ['JEV-DEPLOY.ps1', 'JEV-TEST-DEPLOY.ps1']) {
    const repoCopy = fs.readFileSync(path.join(rootDir, 'jev-brain', name), 'utf8');
    const diskCopy = fs.readFileSync(path.join(outerRoot, name), 'utf8');
    if (path.resolve(rootDir) === path.resolve('C:\\JEV-Brain\\source\\brainhub')) {
      assert.equal(repoCopy, diskCopy, name + ' root copy must stay byte-identical to source copy');
    } else {
      // Isolated development clones must not compare against the user's live root scripts.
      assert.match(repoCopy, /R2544\.345/);
    }
    assert.match(repoCopy, /R2544\.345/);
  }
});
