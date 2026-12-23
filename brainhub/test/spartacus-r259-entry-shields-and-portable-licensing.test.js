'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const engine = require('../engine');
const { marketPacket } = require('../jev-market-packet');
const {
  createSpartacus,
  writeConfig,
  normalizeConfig,
  DEFAULT_CFG,
  SPARTACUS_VERSION,
  evaluateTop3ArenaSignal,
  buildTop3ArenaPlans,
  committeeSupportForSide
} = require('../spartacus');
const {
  createLicenseGuard,
  formatHwidFromParts,
  verifySignedToken,
  verifyRevocationManifest
} = require('../license-guard');

function makeCandles(now, stepMs, count, basePx, driftPerBar, wickPct = 0.004) {
  const closeAt = Math.floor(now / stepMs) * stepMs - 1;
  const arr = [];
  for (let i = 0; i < count; i++) {
    const idxFromEnd = count - 1 - i;
    const ct = closeAt - idxFromEnd * stepMs;
    const ot = ct - stepMs + 1;
    const open = Math.max(1e-6, basePx + i * driftPerBar);
    const close = Math.max(1e-6, open + driftPerBar);
    const hi = Math.max(open, close) * (1 + wickPct);
    const lo = Math.min(open, close) * (1 - wickPct);
    arr.push({ openTime: ot, closeTime: ct, open, high: hi, low: lo, close, volume: 12000 + i * 50 });
  }
  return arr;
}

function makeMixedCandles(now, stepMs, count, basePx, wickPct = 0.005) {
  const closeAt = Math.floor(now / stepMs) * stepMs - 1;
  const arr = [];
  for (let i = 0; i < count; i++) {
    const idxFromEnd = count - 1 - i;
    const ct = closeAt - idxFromEnd * stepMs;
    const ot = ct - stepMs + 1;
    const wave = (i % 2 === 0 ? 1 : -1) * basePx * 0.0018;
    const open = basePx + (i % 4 === 0 ? -wave : wave * 0.4);
    const close = basePx + wave;
    arr.push({
      openTime: ot, closeTime: ct, open,
      high: Math.max(open, close) * (1 + wickPct),
      low: Math.min(open, close) * (1 - wickPct),
      close, volume: 9000
    });
  }
  return arr;
}

test('R2544.259 (1) STRKUSDT SHORT shield blocks PULLBACK_SHORT in UP/non-bearish regime & blocks 1h+4h UP OI squeeze SHORT', async () => {
  const now = Date.parse('2026-12-06T11:20:00Z');
  const k15Up = makeMixedCandles(now, 900000, 64, 0.063, 0.006);
  const k5Mix = makeMixedCandles(now, 300000, 64, 0.063, 0.005);
  const k1 = makeCandles(now, 60000, 30, 0.063, 0.00005, 0.003);
  const k1hUp = makeCandles(now, 3600000, 64, 0.050, 0.0002, 0.004);
  const k4hUp = makeCandles(now, 14400000, 64, 0.040, 0.0003, 0.005);

  const sig = evaluateTop3ArenaSignal({
    sym: 'STRKUSDT',
    uRow: { rank: 1, chg24: 58.4, highPrice: 0.068, lowPrice: 0.039 },
    snap: {
      available: true, ageMs: 100, bid: 0.0632, ask: 0.06324,
      orderFlow: { windows: { '30s': { buyRatio: 0.41, sellRatio: 0.59, priceMoveBps: -6, trades: 120 } } },
      depthSoftContext: { micropriceBps: -1.5 }
    },
    humanChart: { swingState: { m15: 'BULLISH', m5: 'BULLISH' }, orderBlocks: [{ tf: '15m', side: 'BEAR', near: true }] },
    frames: { '15m': k15Up, '5m': k5Mix, '1m': k1 },
    now
  });
  assert.notEqual(sig.trigger, 'PULLBACK_SHORT', 'PULLBACK_SHORT must NOT fire on UP/bullish structure without distribution');

  // Even if Commander reviews SHORT with 1h=UP, 4h=UP, downTfs=0 and OI=+0.67%, shortIntoRocket blocks it!
  const frames = { '1m': k1, '5m': k5Mix, '15m': k15Up, '1h': k1hUp, '4h': k4hUp };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  analyses['5m'].trend = 'MIXED';
  analyses['15m'].trend = 'MIXED';
  analyses['1h'].trend = 'UP';
  analyses['4h'].trend = 'UP';
  const px = analyses['15m'].close;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r259-strk-'));
  writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, marginQuote: 20, leverage: 11, entryMode: 'MARKET' });
  let ordersSent = 0;
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'STRKUSDT', tier: 'TOP6', rank: 1, quoteVolume: 180e6, priceChangePercent: 58.4, highPrice: px * 1.08, lowPrice: px * 0.6 }],
    fetchFrames: async () => frames,
    fetchBook: async () => ({ bid: px, ask: px * 1.0002, bq: 8000, aq: 8000, receivedAt: now, exchangeAt: now - 40 }),
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.67 }, funding: { ratePct: -0.0214 } }),
    microstructureOf: async () => ({ available: true, l2DepthUsd: 60000, state: 'MIXED_OR_NEUTRAL' }),
    commanderTradeFlow: async (_s, t) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, windows: { '30s': { buyQuote: 40000, sellQuote: 44000, deltaQuote: -4000, buyPct: 47.6, trades: 240 }, '120s': { buyQuote: 120000, sellQuote: 135000, deltaQuote: -15000, buyPct: 47.1, trades: 700 } } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analyses, livePrice: px, microstructure: { available: true }, derivatives: { available: true, asOf: now, oiDelta5mPct: 0.67, fundingRate: -0.000214 } }),
    jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'SHORT', p1R: 0.59, confidence: 0.60, reason: 'STRUCTURE' }),
    transport: { _fetchJson: async (_m, ep) => { if (ep === '/fapi/v1/order') ordersSent++; return {}; } }
  });
  await sp.scanTick();
  assert.equal(ordersSent, 0);
  assert.equal(sp.status().telemetry.blocked.SPARTACUS_INSTITUTIONAL_FLOW_CONFLICT, 1);
  assert.equal(sp.status().universe[0].skipReason, 'BALINA_AKISINA_KARSI');
});

test('R2544.259 (2) AVAAIUSDT LONG shields: >=1.20% Top-3 min stop floor, nose-to-OB_BEAR wall (<0.35R) & goxelAgainst>=2 with neutral flow', async () => {
  const now = Date.parse('2026-12-06T11:08:00Z');
  const k1Tight = makeCandles(now, 60000, 30, 0.00894, 0, 0.0012);
  const k5 = makeCandles(now, 300000, 64, 0.00885, 0.000002, 0.003);
  const k15 = makeCandles(now, 900000, 64, 0.0086, 0.000005, 0.004);
  const plans = buildTop3ArenaPlans({
    sym: 'AVAAIUSDT', frames: { '1m': k1Tight, '5m': k5, '15m': k15 },
    book: { bid: 0.00894, ask: 0.008944, bq: 5000, aq: 5000 },
    cfg: normalizeConfig({ ...DEFAULT_CFG, minStopPct: 0.0055, leverage: 15 }),
    uRow: { rank: 2, chg24: 38.0, highPrice: 0.0092, lowPrice: 0.0064 },
    now
  });
  assert.ok(plans.length >= 1);
  assert.ok(plans[0].stopPct >= 0.0120, 'Top-3 stop floor must ignore 0.55% legacy config and enforce >=1.20%, got ' + plans[0].stopPct);

  async function runAvaaiCase({ obWall, gxAgainst, microState, jevConf }) {
    const k15Up = makeCandles(now, 900000, 64, 0.0070, 0.00003, 0.004);
    const k5Up = makeCandles(now, 300000, 64, 0.0087, 0.000004, 0.004);
    const frames = { '1m': k1Tight, '5m': k5Up, '15m': k15Up, '1h': makeCandles(now, 3600000, 64, 0.0065, 0.00003, 0.004), '4h': makeCandles(now, 14400000, 64, 0.0055, 0.00004, 0.005) };
    const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
    const px = analyses['15m'].close;
    analyses['15m'].breakOfStructure = null;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r259-avaai-'));
    writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: true, marginQuote: 20, leverage: 10, entryMode: 'SMART_LIMIT' });
    let ordersSent = 0;
    const sp = createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
      fetchUniverse: async () => [{ symbol: 'AVAAIUSDT', tier: 'TOP6', rank: 4, quoteVolume: 60e6, priceChangePercent: 38.0 }],
      fetchFrames: async () => frames,
      fetchBook: async () => ({ bid: px, ask: px * 1.0002, bq: 8000, aq: 8000, receivedAt: now, exchangeAt: now - 30 }),
      goxelCheck: async () => ({ L: { against: gxAgainst, screens: [] }, S: { against: 0, screens: [] } }),
      committeeVote: async () => ({ voters: 1, tableSize: 1, counts: { LONG: 1, SHORT: 0, WAIT: 0 }, majority: 'LONG', votes: [], authority: 'EVIDENCE_ONLY' }),
      derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.41 }, funding: { ratePct: 0.072 } }),
      microstructureOf: async () => ({ available: true, l2DepthUsd: 40000, state: microState }),
      commanderTradeFlow: async (_s, t) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, windows: { '30s': { buyQuote: 9000, sellQuote: 7000, deltaQuote: 2000, buyPct: 56.2, trades: 80 }, '120s': { buyQuote: 40000, sellQuote: 36000, deltaQuote: 4000, buyPct: 52.6, trades: 300 } } }),
      commanderMarket: async sym => {
        const pkt = marketPacket({ symbol: sym, frames: analyses, livePrice: px, microstructure: { available: true } });
        pkt.levelMap = {
          above: obWall ? [{ p: px * 1.00017, k: '5m:OB_BEAR_INTERNALx2.0+15m:OTE_SHORT' }] : [{ p: px * 1.03, k: '15m:LIQ_SHORTS' }],
          below: [{ p: px * 0.985, k: '15m:OB_BULL' }]
        };
        return pkt;
      },
      jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.64, confidence: jevConf, reason: 'STRUCTURE' }),
      transport: {
        _fetchJson: async (_m, ep, opts) => {
          if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'AVAAIUSDT', status: 'TRADING', filters: [{ filterType: 'PRICE_FILTER', tickSize: '0.00001' }, { filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
          if (ep === '/fapi/v3/positionRisk') return [];
          if (ep === '/fapi/v1/leverage') return { leverage: Number(opts?.params?.leverage || 10) };
          if (_m === 'POST' && ep === '/fapi/v1/order') { ordersSent++; return { symbol: opts.params.symbol, orderId: 1001, clientOrderId: opts.params.newClientOrderId, status: 'FILLED', executedQty: opts.params.quantity, avgPrice: String(px) }; }
          return {};
        },
        async placeRunnerStop() { return { ok: true, algoId: 9001 }; }
      }
    });
    await sp.scanTick();
    return { ordersSent, status: sp.status() };
  }

  // Case A: Opposing 5m:OB_BEAR sits +1.68 bps above entry (< 0.35R) -> BLOCKED with TERS_DUVAR_YAKIN
  const resA = await runAvaaiCase({ obWall: true, gxAgainst: 0, microState: 'NEUTRAL', jevConf: 0.42 });
  assert.equal(resA.ordersSent, 0);
  assert.equal(resA.status.universe[0].skipReason, 'TERS_DUVAR_YAKIN');
  assert.equal(resA.status.telemetry.blocked.SPARTACUS_ENTRY_SHIELD_BLOCKED, 1);

  // Case B: No wall overhead, but Goxel 2 screens against + micro=NEUTRAL + conf=0.42 -> BLOCKED with GOXEL_KARSI
  const resB = await runAvaaiCase({ obWall: false, gxAgainst: 2, microState: 'NEUTRAL', jevConf: 0.42 });
  assert.equal(resB.ordersSent, 0);
  assert.equal(resB.status.universe[0].skipReason, 'GOXEL_KARSI');
  assert.equal(resB.status.telemetry.blocked.SPARTACUS_ENTRY_SHIELD_BLOCKED, 1);

  // Case C: If CONTINUATION_SUPPORT + conf>=0.58 -> allowed AND formats Committee LONG (1/1) instead of LONG (0/1)!
  const resC = await runAvaaiCase({ obWall: false, gxAgainst: 2, microState: 'CONTINUATION_SUPPORT', jevConf: 0.60 });
  assert.equal(resC.ordersSent, 1, 'blocked=' + JSON.stringify(resC.status.telemetry.blocked) + ' skip=' + resC.status.universe[0]?.skipReason);
  assert.equal(resC.status.open[0].committeeSummary, 'LONG (1/1)');
});

test('R2544.259 (3) ZKUSDT LONG shield blocks 5m+15m MIXED + micro=NEUTRAL + BTC lag (-0.66pp) and committeeSupportForSide repairs (0/1)', async () => {
  const cs = committeeSupportForSide({ majority: 'LONG', voters: 1, counts: { LONG: 1, SHORT: 0, WAIT: 0 }, authority: 'EVIDENCE_ONLY' }, 'LONG');
  assert.equal(cs.summary, 'LONG (1/1)');
  assert.equal(cs.forSide, 1);
  assert.equal(cs.againstSide, 0);

  const now = Date.parse('2026-12-06T11:02:00Z');
  const k15 = makeMixedCandles(now, 900000, 64, 0.00602, 0.005);
  const k5 = makeMixedCandles(now, 300000, 64, 0.00602, 0.004);
  const btc15 = makeCandles(now, 900000, 64, 90000, 60, 0.002); // BTC outperforms by >+0.5pp
  const frames = { '1m': makeCandles(now, 60000, 30, 0.00602, 0, 0.002), '5m': k5, '15m': k15, '1h': makeCandles(now, 3600000, 64, 0.0055, 0.00001, 0.004), '4h': makeMixedCandles(now, 14400000, 64, 0.0060, 0.006) };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  analyses['5m'].trend = 'MIXED';
  analyses['15m'].trend = 'MIXED';
  analyses['15m'].breakOfStructure = null;
  const px = analyses['15m'].close;

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r259-zk-'));
  writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, committeeEnabled: false, marginQuote: 20, leverage: 15, entryMode: 'SMART_LIMIT' });
  let ordersSent = 0;
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'ZKUSDT', tier: 'ADAY', rank: 7, quoteVolume: 45e6, priceChangePercent: 11.2 }],
    fetchFrames: async sym => (sym === 'BTCUSDT' ? { '15m': btc15, '5m': makeCandles(now, 300000, 64, 90000, 20, 0.001) } : frames),
    fetchBook: async () => ({ bid: px, ask: px * 1.0003, bq: 9000, aq: 9000, receivedAt: now, exchangeAt: now - 20 }),
    microstructureOf: async () => ({ available: true, l2DepthUsd: 40000, state: 'NEUTRAL' }),
    commanderTradeFlow: async (_s, t) => ({ available: true, source: 'BINANCE_WS_AGGTRADES', asOf: t, windows: { '30s': { buyQuote: 9600, sellQuote: 3000, deltaQuote: 6600, buyPct: 76.2, trades: 90 } } }),
    commanderMarket: async sym => {
      const pkt = marketPacket({ symbol: sym, frames: analyses, livePrice: px, microstructure: { available: true } });
      pkt.benchmark = { symbol: 'BTCUSDT', frames: { '15m': btc15, '5m': makeCandles(now, 300000, 64, 90000, 20, 0.001) } };
      pkt.levelMap = { below: [{ p: px * 0.9988, k: '15m:LIQ_LONGS' }], above: [{ p: px * 1.012, k: '15m:OTE_LONG' }] };
      return pkt;
    },
    jevCommander: async () => ({ ok: true, called: true, decision: 'APPROVE', side: 'LONG', p1R: 0.58, confidence: 0.58, reason: 'STRUCTURE' }),
    transport: { _fetchJson: async (_m, ep) => { if (ep === '/fapi/v1/order') ordersSent++; return {}; } }
  });
  await sp.scanTick();
  assert.equal(ordersSent, 0);
  assert.equal(sp.status().universe[0].skipReason, 'YAPISIZ_YATAY_TUZAK');
  assert.equal(sp.status().telemetry.blocked.SPARTACUS_ENTRY_SHIELD_BLOCKED, 1);
});

test('R2544.259 (4) Portable C# Admin EXE interop, Legal Consent, Clock-Rollback Defense & Mid-Trade Expiry Wind-Down', async () => {
  const adminExe = 'C:\\JEV-Brain\\dist-installer\\GoogleDrive-Hazir-Paket\\2-SADECE-BENIM-ADMIN-KONTROL-GIZLI\\JEV-Lisans-Yonetici.exe';
  assert.ok(fs.existsSync(adminExe), 'Compiled JEV-Lisans-Yonetici.exe must exist');

  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'jev-lic-r259-'));
  const exeOutDir = path.join(tmpDir, 'admin-selftest');
  // R2544.322 (16.12 kurulum JEV_DEPLOY_FAILED): EXE öz-sınaması bu PC'de 6,3–15,6 sn sürüyor; 15 sn sınırı 15,01 sn'de kesti.
  // Sınama işlevi aynı; yalnız süre payı 60 sn.
  execFileSync(adminExe, ['--self-test', exeOutDir], { windowsHide: true, timeout: 60000 });

  const pubJwk = JSON.parse(fs.readFileSync(path.join(exeOutDir, 'license-public-key.json'), 'utf8'));
  const csharpToken = fs.readFileSync(path.join(exeOutDir, 'sample-token.txt'), 'utf8').trim();
  const csharpManifest = JSON.parse(fs.readFileSync(path.join(exeOutDir, 'uzaktan-kontrol.json'), 'utf8'));

  // C#-signed revocation manifest & license token verify cleanly in Node license-guard.js
  const mVer = verifyRevocationManifest(csharpManifest, { pubJwk, minIssuedAtMs: 0 });
  assert.equal(mVer.valid, true, 'C# signed uzaktan-kontrol.json must verify under Node RSA-SHA256');

  // 1) OWNER edition (no client-edition.json) is NEVER blocked
  const ownerRoot = path.join(tmpDir, 'owner-rt');
  fs.mkdirSync(path.join(ownerRoot, 'config'), { recursive: true });
  const ownerGuard = createLicenseGuard({ root: ownerRoot, publicKeyOverride: pubJwk });
  assert.equal(ownerGuard.canOpenNewTrades().ok, true);
  assert.equal(ownerGuard.status().edition, 'OWNER');

  // 2) CLIENT edition enforces Legal Consent -> License -> Anti-Clock-Rollback -> Safe Open-Position Expiry
  const clientRoot = path.join(tmpDir, 'client-rt');
  fs.mkdirSync(path.join(clientRoot, 'config'), { recursive: true });
  fs.writeFileSync(path.join(clientRoot, 'config', 'client-edition.json'), JSON.stringify({ edition: 'CLIENT' }));
  let fakeNow = Date.now();
  const clientGuard = createLicenseGuard({
    root: clientRoot,
    dataDir: path.join(clientRoot, 'data'),
    clock: () => fakeNow,
    publicKeyOverride: pubJwk,
    fetchImpl: async () => ({ ok: true, json: async () => ({ serverTime: fakeNow }) })
  });

  // Step 2a: Legal consent required first
  assert.equal(clientGuard.canOpenNewTrades().reason, 'SPARTACUS_LEGAL_CONSENT_REQUIRED');
  assert.equal(clientGuard.acceptLegalConsent({ confirmText: 'HAYIR', checks: {} }).ok, false);
  assert.equal(clientGuard.acceptLegalConsent({
    confirmText: 'okudum kabul ediyorum',
    checks: { notInvestmentAdvice: true, highLeverageLossRisk: true, apiWithdrawalsDisabled: true, fullUserResponsibility: true }
  }).ok, true);

  // Step 2b: Missing license -> blocked
  assert.equal(clientGuard.canOpenNewTrades().reason, 'SPARTACUS_LICENSE_REQUIRED');

  // Wrong-HWID verification check
  const wrongHwidCheck = verifySignedToken(csharpToken, { pubJwk, expectedHwid: 'JEV-0000-0000-9999', nowMs: fakeNow });
  assert.equal(wrongHwidCheck.valid, false);
  assert.equal(wrongHwidCheck.reason, 'SPARTACUS_LICENSE_HWID_MISMATCH');

  // Activate real C#-signed token for this machine HWID (matching Node + C# HWID!)
  const act = await clientGuard.activateLicense({ licenseKey: csharpToken });
  assert.equal(act.ok, true, JSON.stringify(act));
  assert.equal(clientGuard.canOpenNewTrades().ok, true);
  assert.ok(clientGuard.canOpenNewTrades().remainingDays >= 29);

  // Step 2c: Open a Spartacus lot while license is active, then expire 31 days later ->
  // new entries BLOCKED, existing open lot STILL protected!
  writeConfig(clientRoot, { geriCekilmeR: 0,  commanderScan: true, test: true, live: false, jevEnabled: false, marginQuote: 15, leverage: 10 });
  let stopMoved = false;
  const spClient = createSpartacus({
    root: clientRoot, dataDir: path.join(clientRoot, 'data'), clock: () => fakeNow, autoTimers: false,
    testMode: () => true, armed: () => true, licenseGuard: clientGuard,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchBook: async sym => ({ symbol:sym, receivedAt:fakeNow, exchangeAt:fakeNow, bid: 103.5, ask: 103.6, bq: 5000, aq: 5000 }),
    transport: {
      async _fetchJson() { return []; },
      async placeRunnerStop() { stopMoved = true; return { ok: true, algoId: 88 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  spClient._test.lots.set('spclientopen1', {
    id: 'spclientopen1', sym: 'BTCUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'STANDARD', top3Arena: false,
    mode: 'TEST', qty: 1, origQty: 1, entryPrice: 100, curPx: 103.5, curPct: 0.035, bestPct: 0.035, worstPct: 0,
    slPct: 0.015, stopPx: 98.5, initialStopPx: 98.5, targetPx: 106, stopAlgoId: 87,
    stopPhase: 'KORUMA', stopMoves: 0, partialDone: false, leverage: 10, marginQuote: 15, tickSize: 0.1, lotStep: 0.001, hedge: false,
    openedAt: fakeNow - 60000, status: 'OPEN'
  });

  // Advance clock +31 days past expiry
  fakeNow += 31 * 86_400_000;
  clientGuard.observeExchangeTime(fakeNow);
  assert.equal(clientGuard.canOpenNewTrades().ok, false);
  assert.equal(clientGuard.canOpenNewTrades().reason, 'SPARTACUS_LICENSE_EXPIRED');

  // Clock rollback attack (-25 days backwards!) MUST STILL be blocked by monotonic watermark!
  fakeNow -= 25 * 86_400_000;
  assert.equal(clientGuard.canOpenNewTrades().ok, false);
  assert.equal(clientGuard.canOpenNewTrades().reason, 'SPARTACUS_LICENSE_EXPIRED');
  assert.equal(clientGuard.status().clockRollbackDetected, true);

  // New trade entry blocked
  const blockedOpen = await spClient.openLot({ cand: { sym: 'ETHUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', px: 2000, stopPct: 0.015, targetPct: 0.03 } });
  assert.equal(blockedOpen.ok, false);
  assert.equal(blockedOpen.reason, 'SPARTACUS_LICENSE_EXPIRED');
  const blockedScan = await spClient.scanTick();
  assert.equal(blockedScan.reason, 'SPARTACUS_LICENSE_EXPIRED');

  // Already-open lot STILL gets protective stop move!
  await spClient.manageTick();
  assert.equal(stopMoved, true, 'Existing open position must continue protective stop management even after membership expires');
});

test('R2544.259 (5) Onboarding /kurulum HTML, version identity, LF line endings & built setup.exe verification', () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.368-SPARTACUS');
  const rootDir = path.join(__dirname, '..');
  const setupHtml = fs.readFileSync(path.join(rootDir, 'office-dashboard', 'public', 'setup.html'), 'utf8');
  assert.match(setupHtml, /Minimum PC Gereksinimleri/);
  assert.match(setupHtml, /Önerilen PC Gereksinimleri/);
  assert.match(setupHtml, /OKUDUM KABUL EDIYORUM/);
  assert.match(setupHtml, /Binance Futures/);
  assert.match(setupHtml, /OpenRouter/);

  const manage = fs.readFileSync(path.join(rootDir, 'manage.ps1'), 'utf8');
  assert.ok(manage.includes("'license-guard.js'"));
  assert.doesNotMatch(manage, /\r\n/, 'manage.ps1 must keep LF');

  const licMod = fs.readFileSync(path.join(rootDir, 'license-guard.js'), 'utf8');
  assert.doesNotMatch(licMod, /\r\n/, 'license-guard.js must keep LF');

  const setupExe = 'C:\\JEV-Brain\\dist-installer\\jev-spartacus\\1-Musteri-PC-Kurulum-EXE\\JEV-Brain-Kurulum-R2544.326.exe';
  assert.ok(fs.existsSync(setupExe), 'Compiled Windows installer EXE must exist: ' + setupExe);
  assert.ok(fs.statSync(setupExe).size > 20 * 1024 * 1024, 'Setup EXE should bundle portable Node + app cleanly');
});
