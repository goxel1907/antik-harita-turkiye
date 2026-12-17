'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createSpartacus, writeConfig, scoreEarlyTop3Ignition,
  evaluateTop3ArenaSignal, buildTop3ArenaPlans, computeTop3MaxSafeLeverage,
  computeThesisGuard
} = require('../spartacus');
const { createJevClient, prepareDecisionRequest, protectedCoreTruth } = require('../jev-decision');
const { marketPacket } = require('../jev-market-packet');
const engine = require('../engine');

function makeCandles(now, ms, count = 64, base = 100, spread = 0.4, lastSpread = null) {
  return Array.from({ length: count }, (_, i) => {
    const ot = Math.floor(now / ms) * ms - (count - i) * ms;
    const sp = i === count - 1 && lastSpread != null ? lastSpread : spread;
    return {
      openTime: ot, closeTime: ot + ms - 1,
      open: base, high: base + sp, low: base - sp, close: base,
      volume: 2000, quoteVolume: 200000, takerBuyQuote: 120000
    };
  });
}

test('R2544.251 Top-3 Arena agents fire on IGNITION, LIQ_SWEEP_REVERSAL & PULLBACK_CONTINUATION and reject non-Top3 / flat XLM/HBAR ADAY coins', () => {
  // Non-gainer coins like XLM (+0.1%) or HBAR (-0.3%) must NOT enter ADAY pool anymore
  assert.equal(scoreEarlyTop3Ignition({ ticker: { symbol: 'XLMUSDT', priceChangePercent: '0.1', lastPrice: '0.11' } }).eligible, false);
  assert.equal(scoreEarlyTop3Ignition({ ticker: { symbol: 'HBARUSDT', priceChangePercent: '-0.3', lastPrice: '0.20' } }).eligible, false);
  assert.equal(scoreEarlyTop3Ignition({ ticker: { symbol: 'STRONGUSDT', priceChangePercent: '4.5', lastPrice: '1.2', highPrice: '1.21', lowPrice: '1.1' }, histRows: [{ rank: 30, px: 1.18, qv: 20e6 }, { rank: 15, px: 1.2, qv: 25e6 }] }).eligible, true);

  const now = 1796492400000;
  // Agent 1: TOP3_IGNITION_BREAKOUT on #1 CKBUSDT (+89.66%)
  const ign = evaluateTop3ArenaSignal({
    sym: 'CKBUSDT',
    uRow: { rank: 1, chg24: 89.66 },
    snap: {
      available: true, ageMs: 300, bid: 0.015, ask: 0.01501,
      orderFlow: {
        windows: { '30s': { buyRatio: 0.68, sellRatio: 0.32, priceMoveBps: 28, trades: 95 }, '3s': { buyRatio: 0.72, sellRatio: 0.28 } },
        tradeClock: { fast: { buyRatio: 0.72, priceMoveBps: 14 }, noiseBps20: 6, intensityRatio: 2.1 }
      }
    },
    deriv: { oi: { delta5mPct: 0.65 } },
    now
  });
  assert.equal(ign.triggered, true);
  assert.equal(ign.side, 'LONG');
  assert.equal(ign.agent, 'TOP3_IGNITION_BREAKOUT');

  // Agent 2: TOP3_LIQ_SWEEP_REVERSAL SHORT at +60% top
  const rev = evaluateTop3ArenaSignal({
    sym: 'CKBUSDT',
    uRow: { rank: 1, chg24: 60.0 },
    snap: {
      available: true, ageMs: 250, bid: 0.02, ask: 0.02002,
      orderFlow: { windows: { '30s': { buyRatio: 0.36, sellRatio: 0.64, priceMoveBps: -12, trades: 40 } } },
      depthDynamics: { absorption: { available: true, type: 'BUY_AGGRESSION_ABSORBED_AT_ASK' } },
      observedLiquidations: { longLiquidatedQuote: 1200, shortLiquidatedQuote: 18500 }
    },
    now
  });
  assert.equal(rev.triggered, true);
  assert.equal(rev.side, 'SHORT');
  assert.equal(rev.agent, 'TOP3_LIQ_SWEEP_REVERSAL');

  // Agent 3: TOP3_PULLBACK_CONTINUATION LONG from OB zone
  const pb = evaluateTop3ArenaSignal({
    sym: 'STRKUSDT',
    uRow: { rank: 2, chg24: 44.3 },
    snap: {
      available: true, ageMs: 200, bid: 0.05, ask: 0.05002,
      orderFlow: { windows: { '30s': { buyRatio: 0.61, sellRatio: 0.39, priceMoveBps: 8, trades: 30 } } },
      depthSoftContext: { micropriceBps: 1.4 }
    },
    humanChart: { orderBlocks: [{ tf: '15m', side: 'BULL', near: true }] },
    now
  });
  assert.equal(pb.triggered, true);
  assert.equal(pb.side, 'LONG');
  assert.equal(pb.agent, 'TOP3_PULLBACK_CONTINUATION');
});

test('R2544.251 buildTop3ArenaPlans unlocks +90% gainers with 1m vurkac stops & coin max safe leverage while keeping JEV packets <=48KB', () => {
  const now = Date.parse('2026-12-05T17:40:00Z');
  const k15Wide = makeCandles(now, 900000, 64, 100, 0.6, 4.1); // wide 4.1% 15m candle
  const k5 = makeCandles(now, 300000, 64, 100, 0.5, 0.5);
  const k1Tight = makeCandles(now, 60000, 30, 100, 0.25, 0.25); // ~0.5% vurkac swing
  const cfg = { leverage: 13, minStopPct: 0.0055, maxStopPct: 0.035, minRR: 2, minLiqRoomR: 1.5, longEnabled: true, shortEnabled: true, entryMode: 'MARKET' };
  const uRow = { rank: 1, tier: 'TOP6', chg24: 89.66, highPrice: 100.8, lowPrice: 52.5 };

  const plans = buildTop3ArenaPlans({
    sym: 'CKBUSDT',
    frames: { '15m': k15Wide, '5m': k5, '1m': k1Tight },
    book: { bid: 99.99, ask: 100.01, bq: 500, aq: 500 },
    cfg,
    uRow,
    now
  });
  assert.equal(plans.length, 2);
  assert.equal(plans[0].lane, 'TOP3_ARENA');
  assert.equal(plans[0].stopBasis, '1M_VURKAC_SWING');
  assert.ok(plans[0].safeLev >= 17, '1.20% minimum Top-3 structural stop floor unlocks >=17x safe leverage, got ' + plans[0].safeLev);
  assert.equal(computeTop3MaxSafeLeverage(0.006, 25), 25); // respects exchange bracket ceiling
  assert.equal(computeTop3MaxSafeLeverage(0.025), 8); // 21% max 1R risk ceiling on wide 2.5% stop
  assert.ok(plans[0].targetPct >= plans[0].stopPct * 4);

  // Verify adding top3Arena evidence stays <=48KB and coreTruthProtected=true
  const frames = { '5m': k5, '15m': k15Wide, '1h': makeCandles(now, 3600000, 64, 100, 0.8), '4h': makeCandles(now, 14400000, 64, 100, 1.2) };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const coreMarketPacket = marketPacket({ symbol: 'CKBUSDT', frames: analyses, livePrice: 100, microstructure: { available: true, bid: 99.99, ask: 100.01 } });
  const req = prepareDecisionRequest({
    state: {
      coreMarketPacket,
      record: {
        contract: 'SPARTACUS_COMMANDER_V1', symbol: 'CKBUSDT', ownerTF: '15m',
        executablePlans: { LONG: plans[0], SHORT: plans[1] },
        evidence: {
          top3Arena: { active: true, rank: 1, change24Pct: 89.66, trigger: 'IGNITION_LONG', agent: 'TOP3_IGNITION_BREAKOUT', score: 88, maxSafeLev: plans[0].safeLev },
          binance: { book: { bid: 99.99, ask: 100.01 } }
        }
      }
    },
    questions: { decision: { type: 'choice', criteria: { WAIT: 'Wait', LONG: 'Long', SHORT: 'Short' } } }
  });
  assert.equal(req.ok, true, req.diagnostics?.blockReason);
  assert.ok(req.diagnostics.bytes <= 48000);
  assert.equal(req.diagnostics.coreTruthProtected, true);
});

test('R2544.251 top3ArenaTick dispatches #1 CKBUSDT immediately at coin max safe leverage while reserving 1 of 2 slots for Top-3', async () => {
  const now = Date.parse('2026-12-05T17:40:00Z');
  const frames = {
    '1m': makeCandles(now, 60000, 30, 100, 0.25),
    '5m': makeCandles(now, 300000, 64, 100, 0.45),
    '15m': makeCandles(now, 900000, 64, 100, 0.55),
    '1h': makeCandles(now, 3600000, 64, 100, 0.8),
    '4h': makeCandles(now, 14400000, 64, 100, 1.2)
  };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r251-arena-'));
  writeConfig(root, { geriCekilmeR: 0,  commanderScan: true, top3IgnitionEnabled: true, test: false, live: true, committeeEnabled: false, marginQuote: 25, leverage: 13, maxPositions: 2, entryMode: 'MARKET' });
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');

  const postedLevs = [];
  let jevCalls = 0, sentPacket = null;
  const client = createJevClient({
    root, clock: () => now, apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_url, init) => {
      jevCalls++;
      sentPacket = JSON.parse(init.body);
      return new Response(JSON.stringify({
        answers: { decision: { choice: 'LONG', confidence: 0.72 }, p_1r_long: { noul: 0.78 }, p_1r_short: { noul: 0.22 }, reason: { choice: 'FLOW' } }
      }));
    }
  });

  const quote = { bid: 99.99, ask: 100.01, bq: 500, aq: 500, receivedAt: now, exchangeAt: now - 100 };
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
    credentials: () => ({ apiKey: 'TESTKEY', apiSecret: 'TESTSECRET' }),
    fetchUniverse: async () => [
      { symbol: 'CKBUSDT', tier: 'TOP6', rank: 1, priceChangePercent: '89.66', highPrice: '100.4', lowPrice: '52.8', quoteVolume: '194000000' },
      { symbol: 'PARTIUSDT', tier: 'ADAY', rank: 8, priceChangePercent: '4.2', quoteVolume: '30000000' }
    ],
    fetchFrames: async () => frames,
    fetchBook: async () => quote,
    streamSnapshotOf: sym => sym === 'CKBUSDT' ? {
      available: true, ageMs: 120, bid: 99.99, ask: 100.01, asOf: now - 120,
      orderFlow: { windows: { '30s': { buyRatio: 0.69, sellRatio: 0.31, priceMoveBps: 24, trades: 70 } }, tradeClock: { fast: { buyRatio: 0.71, priceMoveBps: 11 }, noiseBps20: 5, intensityRatio: 1.9 } }
    } : null,
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.7 }, funding: { ratePct: -0.02 } }),
    microstructureOf: async () => ({ available: true, l2DepthUsd: 60000, depth20Imbalance: 0.25 }),
    commanderTradeFlow: async (_sym, asOf) => ({ available: true, source: 'BINANCE_WS', asOf, lastTradeAt: asOf - 50, windows: { '30s': { buyQuote: 70000, sellQuote: 30000, deltaQuote: 40000, buyPct: 70, trades: 120 }, '120s': { buyQuote: 180000, sellQuote: 90000, deltaQuote: 90000, buyPct: 66.7, trades: 300 } } }),
    liquidationsOf: async () => ({ ws15m: { count: 2, longQuote: 500, shortQuote: 12000 } }),
    commanderMarket: async sym => marketPacket({ symbol: sym, frames: analyses, timingFrames: { '1m': engine.structure(frames['1m'], '1m') }, livePrice: 100, microstructure: { available: true, ...quote } }),
    jevCommander: client.sovereignSpartacusCommander,
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/exchangeInfo') return { symbols: [{ symbol: 'CKBUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }, { symbol: 'PARTIUSDT', filters: [{ filterType: 'LOT_SIZE', stepSize: '0.01', minQty: '0.01' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] }] };
        if (ep === '/fapi/v1/leverageBracket') return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: 25 }] }];
        if (ep === '/fapi/v3/positionRisk') return [];
        if (ep === '/fapi/v1/leverage') { postedLevs.push(Number(params.leverage)); return { symbol: params.symbol, leverage: Number(params.leverage) }; }
        if (ep === '/fapi/v1/order') return { symbol: params.symbol, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: params.quantity, avgPrice: String(quote.ask) };
        return {};
      },
      async placeRunnerStop() { return { ok: true, algoId: 701 }; }
    }
  });

  // Put 1 non-Top3 lot in open lots and ensure lastUniverse has CKBUSDT as Top-3
  sp._test.lots.set('sp111111111111', {
    id: 'sp111111111111', sym: 'VANAUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'STANDARD', top3Arena: false,
    mode: 'LIVE', qty: 10, origQty: 10, entryPrice: 10, curPx: 10, stopPx: 9.8, slPct: 0.02, status: 'OPEN', openedAt: now - 60000
  });

  // First let top3ArenaTick refresh universe & trigger CKBUSDT directly into the 2nd (reserved) slot
  const tickRes = await sp.top3ArenaTick();
  assert.equal(tickRes.dispatched, 'CKBUSDT');
  assert.equal(jevCalls, 1);
  assert.ok(sentPacket.state.record.evidence.top3Arena.active);
  assert.equal(postedLevs[0], 13); // R2544.327 likidite kaldıracı: makas 2x ek kayma payı 14x→13x (marj aynı). Önce: 1.20% min structural stop: R2544.325 kayma payı ile 0,21/(0,012+0,003)=14x (önce 17x)
  const openRows = sp.status().open;
  assert.equal(openRows.length, 2);
  const ckb = openRows.find(x => x.sym === 'CKBUSDT');
  assert.equal(ckb.top3Arena, true);
  assert.equal(ckb.leverage, 13); // R2544.325 kayma payı (önce 17)

  // Now test VIP slot reservation directly when only 1 standard lot is open: a 2nd non-Top3 lot must be blocked with SPARTACUS_TOP3_SLOT_RESERVED
  sp._test.lots.delete(ckb.id);
  const blockedStd = await sp.openLot({ cand: { sym: 'PARTIUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', px: 10, stopPct: 0.01, targetPct: 0.02 }, book: { bid: 9.99, ask: 10.01, bq: 100, aq: 100 } });
  assert.equal(blockedStd.ok, false);
  assert.equal(blockedStd.reason, 'SPARTACUS_TOP3_SLOT_RESERVED');
});

test('R2544.251 fixes ALGO/XLM/PARTI early exits and carries Top-3 wave profits across +2R/+5R/+8R', async () => {
  const nowBase = Date.parse('2026-12-05T17:28:50Z');
  // Case 1: ALGOUSDT SHORT reversal where 15m trend was ALREADY UP at entry and 15m boundary ticked 70s later with NO bearish BOS -> barrierHoldRecommended MUST remain true
  const algoGuard = computeThesisGuard(
    {
      setup: 'JEV_COMMANDER_15M', side: 'SHORT', slPct: 0.025, curPct: -0.0018, bestPct: 0,
      openedAt: nowBase, priceAt: nowBase + 120000,
      entryContext: { closed15m: { at: Math.floor(nowBase / 900000) * 900000 - 1 }, trends: { '15m': 'UP' } }
    },
    { m15Closed: { at: Math.floor(nowBase / 900000) * 900000 + 899999 }, m15Trend: 'UP', m15Bos: null },
    { state: 'NEUTRAL' }
  );
  assert.equal(algoGuard.closed15mBrokeAgainst, false);
  assert.equal(algoGuard.barrierHoldRecommended, true);

  // Case 2: XLMUSDT at +0.19R (bestR 0.42 -> inNormalPullbackBand extended to < 0.85R) also stays protected
  const xlmGuard = computeThesisGuard(
    {
      setup: 'JEV_COMMANDER_15M', side: 'SHORT', slPct: 0.0091, curPct: 0.0017, bestPct: 0.0038,
      openedAt: nowBase - 360000, priceAt: nowBase,
      entryContext: { closed15m: { at: Math.floor((nowBase - 360000) / 900000) * 900000 - 1 }, trends: { '15m': 'UP' } }
    },
    { m15Closed: { at: Math.floor(nowBase / 900000) * 900000 - 1 }, m15Trend: 'UP', m15Bos: null },
    { state: 'NEUTRAL' }
  );
  assert.equal(xlmGuard.barrierHoldRecommended, true);

  // Case 3: manageTick refuses PARTIAL_TP at +0.46R (PARTIUSDT scenario) and carries protected Top-3 runner instead of low-conf EXIT_NOW
  let now = nowBase;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r251-carry-'));
  writeConfig(root, { geriCekilmeR: 0,  enabled: true, test: true, live: false, jevEnabled: true, marginQuote: 25, leverage: 25, entryMode: 'MARKET', erkenKismi: false }); // R2544.327: eski iz süren yol (erken kısmi kapalı) korunur
  let manageChoice = 'PARTIAL_PROFIT', manageConf = 0.25, partialOrders = 0, exitOrders = 0, liveBid = 100.46;
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'TEST', apiSecret: 'TEST' }),
    fetchFrames: async () => ({ '5m': makeCandles(now, 300000), '15m': makeCandles(now, 900000) }),
    fetchBook: async () => ({ bid: liveBid, ask: liveBid + 0.01, bq: 500, aq: 500 }),
    microstructureOf: async () => ({ available: true, state: 'NEUTRAL' }),
    jevManage: async () => ({
      ok: true, called: true,
      posActions: [{ id: 'lotTop3', sym: 'CKBUSDT', side: 'LONG', action: manageChoice.startsWith('PARTIAL') ? 'PARTIAL_TP' : 'EXIT_NOW', reason: 'PROFIT_PROTECTION', decision: { choice: manageChoice, confidence: manageConf } }]
    }),
    transport: {
      async _fetchJson(_m, ep, { params = {} } = {}) {
        if (ep.endsWith('positionRisk')) return [{ symbol: 'CKBUSDT', positionSide: 'BOTH', positionAmt: '10' }];
        if (ep.endsWith('/order')) {
          if (Number(params.quantity) < 10) partialOrders++; else exitOrders++;
          return { orderId: 99, status: 'FILLED', executedQty: params.quantity, avgPrice: '101.2' };
        }
        return [];
      },
      async placeRunnerStop() { return { ok: true, algoId: 505 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });

  const runnerLot = {
    id: 'lotTop3', sym: 'CKBUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    mode: 'LIVE', qty: 10, origQty: 10, entryPrice: 100, curPx: 100.46, curPct: 0.0046, bestPct: 0.0062, worstPct: 0,
    slPct: 0.01, tpPct: 0.04, stopPx: 99, initialStopPx: 99, targetPx: 104, stopAlgoId: 1, stopPhase: 'KORUMA',
    stopMoves: 0, partialDone: false, leverage: 25, marginQuote: 25, hedge: false, openedAt: now - 120000, priceAt: now, status: 'OPEN',
    entryContext: { closed15m: { at: Math.floor(now / 900000) * 900000 - 1 }, trends: { '15m': 'UP' } }
  };
  sp._test.lots.set('lotTop3', runnerLot);
  await sp.manageTick();
  assert.equal(partialOrders, 0, 'PARTIAL_TP at +0.46R must NOT dump 35-40%');
  assert.equal(runnerLot.partialDone, false);

  // Weak-confidence EXIT_NOW on protected runner in profit (+0.90R) redirects to TIGHTEN instead of market closing
  liveBid = 100.9; runnerLot.curPct = 0.009; runnerLot.bestPct = 0.009; runnerLot.stopPhase = 'BASABAS'; runnerLot.stopPx = 100.22; runnerLot.stopMoves = 1;
  now += 65000;
  manageChoice = 'EXIT_STRUCTURE'; manageConf = 0.45;
  await sp.manageTick();
  assert.equal(exitOrders, 0, 'weak-confidence EXIT_STRUCTURE on protected Top-3 runner must carry via TIGHTEN, not exit');
  assert.equal(sp.status().telemetry.runnerCarries, 1);

  // At +4.5R and +7.5R desiredTrail adapts breathing room and locks climax windfall; partial takes 35% leaving 65% runner
  runnerLot.curPct = 0.045; runnerLot.bestPct = 0.045;
  const trailMid = sp._test.desiredTrail(runnerLot);
  assert.equal(trailMid.phase, 'IZ_SUREN');
  assert.ok(trailMid.wantPx > 103.5 && trailMid.wantPx < 104.1, 'at +4.5R wave trail gives ~0.62R breathing room: ' + trailMid.wantPx);
  runnerLot.bestPct = 0.075; runnerLot.curPct = 0.075; runnerLot.stopPhase = 'IZ_SUREN'; runnerLot.stopPx = trailMid.wantPx;
  const trailClimax = sp._test.desiredTrail(runnerLot);
  assert.ok(trailClimax.wantPx > 107.0, 'at +7.5R climax locks windfall gains tightly: ' + trailClimax.wantPx);

  const resPartial35 = await sp._test.partialTakeProfit(runnerLot, 'OTO_KISMI_KAR');
  assert.equal(resPartial35.ok, true);
  assert.equal(runnerLot.qty, 6.5); // 35% banked, 65% runner left!
});
