'use strict';
// R2544.346 ALGO LONG (sp4dee9c1d6b10) + Codex R345 two open findings adversarial suite.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sp = require('../spartacus');
const mmState = require('../microstructure-state');
const { createJevClient } = require('../jev-decision');
const jcc = require('../jev-complete-context');

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function buildFrames(now, base = 0.1109, drift = -0.0002) {
  const mk = (ms, n) => {
    const end = Math.floor(now / ms) * ms - 1;
    return Array.from({ length: n }, (_, i) => {
      const closeTime = end - (n - 1 - i) * ms;
      const openTime = closeTime - (ms - 1);
      const px = base + (i - n + 1) * drift * (ms / 60000);
      return {
        openTime, closeTime,
        open: px, high: px * 1.002, low: px * 0.998, close: px * 1.0005,
        volume: 10000, quoteVolume: 10000 * px, takerBuyQuote: 10000 * px * 0.62
      };
    });
  };
  return {
    '1m': mk(60000, 120),
    '3m': mk(180000, 150),
    '5m': mk(300000, 120),
    '15m': mk(900000, 120),
    '30m': mk(1800000, 96),
    '1h': mk(3600000, 96),
    '4h': mk(14400000, 84),
    observations: {
      '1m': { observedAt: now - 50 },
      '3m': { observedAt: now - 50 },
      '5m': { observedAt: now - 50 }
    }
  };
}

test('R346-1 (Codex #1): invalid, stale, future, or missing-timestamp 30s/120s windows are NEVER reliable (LONG & SHORT, incl. final wire payload)', async () => {
  const now = Date.parse('2026-12-20T21:12:21.220Z');
  for (const side of ['LONG', 'SHORT']) {
    const adverseBuy = side === 'LONG' ? 0.2038 : 0.7962;
    const adverseMove = side === 'LONG' ? -11.35 : 11.35;
    const cases = [
      ['valid=false + stale 60s', { valid: false, reason: 'STALE_FLOW', tradeAt: now - 60000, quoteAt: now - 100, trades: 30, coverageMs: 29000, buyRatio: adverseBuy, moveBps: adverseMove }],
      ['valid=false + fresh ts', { valid: false, reason: 'UPSTREAM_INVALID', tradeAt: now - 200, quoteAt: now - 100, trades: 40, coverageMs: 29500, buyRatio: adverseBuy, moveBps: adverseMove }],
      ['valid=true + stale 60s', { valid: true, tradeAt: now - 60000, quoteAt: now - 100, trades: 40, coverageMs: 29500, buyRatio: adverseBuy, moveBps: adverseMove }],
      ['valid=true + future tradeAt', { valid: true, tradeAt: now + 500, quoteAt: now - 100, trades: 40, coverageMs: 29500, buyRatio: adverseBuy, moveBps: adverseMove }],
      ['valid=true + future quoteAt', { valid: true, tradeAt: now - 100, quoteAt: now + 500, trades: 40, coverageMs: 29500, buyRatio: adverseBuy, moveBps: adverseMove }],
      ['valid=true + missing tradeAt', { valid: true, tradeAt: null, quoteAt: now - 100, trades: 40, coverageMs: 29500, buyRatio: adverseBuy, moveBps: adverseMove }],
      ['valid=undefined + high count', { tradeAt: now - 100, quoteAt: now - 100, trades: 40, coverageMs: 29500, buyRatio: adverseBuy, moveBps: adverseMove }]
    ];
    for (const [label, win30] of cases) {
      const win120 = { ...win30, coverageMs: 118000 };
      const mhf = sp.buildManageMultiHorizonFlow({
        side,
        exitContext: { flow: 'FOLLOW', flowSource: 'CLOSED_2X1M_BARS', closedAt: now - 21221 },
        kartalGoz: { flowAsOf: win30.tradeAt, bookAsOf: win30.quoteAt, windows: { '30s': win30, '120s': win120 } },
        now
      });
      assert.equal(mhf.live30s.reliable, false, `${side} 30s ${label}`);
      assert.equal(mhf.live120s.reliable, false, `${side} 120s ${label}`);
      assert.equal(mhf.divergence.live30sAdverse, false, `${side} live30sAdverse ${label}`);
      assert.equal(mhf.divergence.favorableTapeAdversePrice120s, false, `${side} fav120 ${label}`);
      assert.equal(mhf.divergence.closedFollowVsLiveAdverse, false, `${side} closedFollowVsLiveAdverse ${label}`);
      assert.ok(mhf.live30s.invalidReason, `${side} 30s invalidReason ${label}`);
    }
  }

  // Wire verification of invalid window remaining reliable=false in serialized manage body
  const root = mkTmp('r346-wire-inv-');
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
  let sentBody = null;
  const client = createJevClient({
    root, clock: () => now, apiKey: 'sk-or-v1-' + 'a'.repeat(40),
    fetchImpl: async (_url, init) => {
      sentBody = init.body;
      return new Response(JSON.stringify({ answers: { pos_1: { choice: 'HOLD_UNCERTAIN', confidence: 0.4, probabilities: { HOLD_UNCERTAIN: 0.4 } } } }));
    }
  });
  const mhfInv = sp.buildManageMultiHorizonFlow({
    side: 'LONG',
    exitContext: { flow: 'FOLLOW', flowSource: 'CLOSED_2X1M_BARS', closedAt: now - 21221 },
    kartalGoz: { flowAsOf: now - 60000, bookAsOf: now - 100, windows: { '30s': { valid: false, tradeAt: now - 60000, trades: 30, coverageMs: 29000, buyRatio: 0.2038, moveBps: -11.35 } } },
    now
  });
  const res = await client.sovereignSpartacusManage({
    openPositions: [{ id: 'p1', sym: 'ALGOUSDT', side: 'LONG', priceFresh: true, curPx: 0.111, pnlR: 0.1, mfeR: 0.35, quoteEvidence: { last: { bid: 0.111, ask: 0.11105, exchangeAt: now - 20, receivedAt: now - 10 } }, multiHorizonFlow: mhfInv }]
  });
  assert.equal(res.ok, true);
  assert.ok(Number.isFinite(res.preSerializeBytes) && Number.isFinite(res.requestBytes));
  const exp = jcc.expandDecisionState(JSON.parse(sentBody).state);
  assert.equal(exp.record.openPositions[0].multiHorizonFlow.live30s.reliable, false);
  assert.equal(exp.record.openPositions[0].multiHorizonFlow.divergence.closedFollowVsLiveAdverse, false);
});

test('R346-2 (Codex #2): multiHorizonFlow built BEFORE quota check, 30s confirmed breakdown vs 45s emergency floor, committee gate, and stale-at-send rollback', async () => {
  for (const side of ['LONG', 'SHORT']) {
    const isLong = side === 'LONG';
    const home = mkTmp('r346-codex2-');
    fs.mkdirSync(path.join(home, 'config'), { recursive: true });
    fs.writeFileSync(path.join(home, 'config', 'jev.json'), '{"enabled":true}');
    sp.writeConfig(home, { enabled: true, test: true, live: false, jevEnabled: true, committeeEnabled: true, jevManageMode: 'REFEREE', jevManageMaxCalls: 2, jevManageCooldownSec: 180 });
    let now = Date.parse('2026-12-20T21:20:00.000Z');
    const ep = 1.0000;
    const curPx = isLong ? 0.9981 : 1.0019; // -0.19R
    const bestPct = 0.0035; // +0.35R
    let commMode = 'EXIT';
    let flowFresh = true;
    let sentBodies = [];
    const jevClient = createJevClient({
      root: home, clock: () => now, apiKey: 'sk-or-v1-' + 'b'.repeat(40),
      fetchImpl: async (_url, init) => {
        sentBodies.push(init.body);
        return new Response(JSON.stringify({ answers: { pos_1: { choice: 'HOLD_UNCERTAIN', confidence: 0.45, probabilities: { HOLD_UNCERTAIN: 0.45 } } } }));
      }
    });
    const bot = sp.createSpartacus({
      root: home, dataDir: path.join(home, 'data'), clock: () => now, autoTimers: false,
      testMode: () => true, armed: () => true,
      credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
      transport: {
        async _fetchJson(_m, epUrl) {
          if (epUrl.includes('positionRisk')) return [{ symbol: 'ALGOUSDT', positionAmt: isLong ? '100' : '-100', entryPrice: String(ep), markPrice: String(curPx) }];
          return [];
        },
        async placeRunnerStop() { return { ok: true, algoId: 901 }; },
        async cancelAlgoOrder() { return { ok: true }; }
      },
      fetchFrames: async () => {
        const fr = buildFrames(now, curPx, isLong ? -0.002 : 0.002);
        const prev = fr['1m'].at(-2), last = fr['1m'].at(-1);
        if (isLong) { last.open = prev.low * 1.0005; last.high = prev.low * 1.001; last.low = prev.low * 0.996; last.close = prev.low * 0.997; }
        else { last.open = prev.high * 0.9995; last.high = prev.high * 1.004; last.low = prev.high * 0.999; last.close = prev.high * 1.003; }
        return fr;
      },
      fetchBook: async () => ({ symbol: 'ALGOUSDT', bid: curPx, ask: curPx + 0.0006, bq: 50000, aq: 50000, receivedAt: now - 10, exchangeAt: now - 20 }),
      streamSnapshotOf: () => ({
        symbol: 'ALGOUSDT', available: true,
        asOf: flowFresh ? now - 50 : now - 15000,
        bookAsOf: flowFresh ? now - 50 : now - 15000,
        cvdAsOf: flowFresh ? now - 50 : now - 15000,
        spreadBps: 6,
        orderFlow: {
          windows: {
            '30s': { trades: 65, buyRatio: isLong ? 0.20 : 0.80, sellRatio: isLong ? 0.80 : 0.20, priceMoveBps: isLong ? -5 : 5, coverageMs: 29800, buyQuote: isLong ? 2000 : 8000, sellQuote: isLong ? 8000 : 2000 },
            '120s': { trades: 200, buyRatio: isLong ? 0.58 : 0.42, sellRatio: isLong ? 0.42 : 0.58, priceMoveBps: isLong ? -4 : 4, coverageMs: 118000, buyQuote: 12000, sellQuote: 8000 }
          }
        }
      }),
      committeeManageVote: async (posRow) => {
        // Prove multiHorizonFlow is ALREADY populated BEFORE committee & quota decision!
        assert.equal(posRow.multiHorizonFlow?.live30s?.reliable, true, `${side} multiHorizonFlow must be ready before committee`);
        if (commMode === 'HOLD') return { voters: 3, counts: { HOLD: 3, EXIT_NOW: 0, PARTIAL_TP: 0, TIGHTEN_STOP: 0 }, majority: 'HOLD', votes: [] };
        if (commMode === 'EXIT_THEN_STALE') { flowFresh = false; now += 1000; }
        return { voters: 3, counts: { HOLD: 0, EXIT_NOW: 3, PARTIAL_TP: 0, TIGHTEN_STOP: 0 }, majority: 'EXIT_NOW', votes: [] };
      },
      jevManage: jevClient.sovereignSpartacusManage
    });
    const mkLot = () => ({
      id: 'lot-c2', sym: 'ALGOUSDT', side, setup: 'JEV_COMMANDER_15M', lane: 'STANDARD', mode: 'TEST', status: 'OPEN',
      openedAt: now - 180000, entryPrice: ep, curPx, curPct: -0.0019, bestPct, worstPct: -0.0019, slPct: 0.01,
      qty: 100, origQty: 100, marginQuote: 30, leverage: 12,
      stopPx: isLong ? 0.990 : 1.010, initialStopPx: isLong ? 0.990 : 1.010, stopAlgoId: 77, stopPhase: 'KORUMA',
      tickSize: 0.0001, lotStep: 1,
      jevRefereeCalls: 1, lastJevRefereeAt: now - 35000,
      lastJevRefereeState: { at: now - 35000, curR: 0.03, choice: 'HOLD_THESIS', signalsKey: 'FLOW_CONTRADICTION' },
      lastJev: { at: now - 35000, action: 'HOLD' }
    });

    // (a) Committee NO_ALARM -> returns before JEV without burning slot 2
    commMode = 'HOLD';
    bot._test.lots.set('lot-c2', mkLot());
    await bot.manageTick();
    assert.equal(sentBodies.length, 0, `${side} committee HOLD must not call JEV`);
    assert.equal(bot._test.lots.get('lot-c2').jevRefereeCalls, 1);
    assert.ok(bot._test.telemetry.hybridSkipReasons?.COMMITTEE_NO_ALARM >= 1, `${side} step (a) must actually reach committee gate, got ${JSON.stringify(bot._test.telemetry.hybridSkipReasons)}`);

    // (b) Committee EXIT_NOW + flow turns stale during committee wait -> send-time check rolls back quota & skips paid JEV!
    now += 25000;
    commMode = 'EXIT_THEN_STALE';
    flowFresh = true;
    const lotStale = mkLot();
    lotStale.lastJevRefereeAt = now - 35000;
    lotStale.lastJevRefereeState.at = now - 35000;
    lotStale.lastCommitteeManageAt = 0;
    bot._test.lots.set('lot-c2', lotStale);
    await bot.manageTick();
    assert.equal(sentBodies.length, 0, `${side} stale flow at send must abort bypassed 30s call`);
    assert.equal(bot._test.lots.get('lot-c2').jevRefereeCalls, 1, `${side} quota rolled back`);
    assert.ok(bot._test.telemetry.hybridSkipReasons?.STALE_FLOW_AT_SEND_COOLDOWN_RESTORED >= 1, `${side} expected STALE_FLOW_AT_SEND_COOLDOWN_RESTORED, got ${JSON.stringify(bot._test.telemetry.hybridSkipReasons)} lastSkip=${JSON.stringify(bot._test.lots.get('lot-c2').lastHybridSkip)}`);

    // (c) Fresh flow + committee EXIT_NOW -> 30s confirmed losing breakdown fires 2/2 and reaches final wire payload
    now += 25000;
    commMode = 'EXIT';
    flowFresh = true;
    const lotFire = mkLot();
    lotFire.lastJevRefereeAt = now - 35000;
    lotFire.lastJevRefereeState.at = now - 35000;
    lotFire.lastCommitteeManageAt = 0;
    bot._test.lots.set('lot-c2', lotFire);
    await bot.manageTick();
    assert.equal(sentBodies.length, 1, `${side} fresh confirmed breakdown at 35s must reach JEV`);
    assert.equal(bot._test.lots.get('lot-c2').jevRefereeCalls, 2);
    const exp = jcc.expandDecisionState(JSON.parse(sentBodies[0]).state);
    assert.equal(exp.record.openPositions[0].multiHorizonFlow.live30s.reliable, true);
    assert.equal(exp.record.openPositions[0].freeCommitteeAlarm.cooldownRule, 'CONFIRMED_LOSING_BREAKDOWN_30S');
  }
});

test('R346-3 (ALGO real timestamps): sourceAgeMs vs deliveryAgeMs, Kartal tradeAt, spot null skew, dynamic OI age, requestId summary', () => {
  const srcBookAt = 1797800421937;
  const recvAt = 1797800424094; // 2157 ms lag
  const oiSample = recvAt - 320000;
  const provDec = sp.buildSourceProvenanceManifest({
    stage: 'DECISION', at: recvAt,
    book: { bid: 0.11080, ask: 0.11082, exchangeAt: srcBookAt, receivedAt: recvAt },
    kartalGoz: { flowAsOf: recvAt - 447, bookAsOf: srcBookAt, windows: { '30s': { valid: true, tradeAt: recvAt - 447, quoteAt: srcBookAt, trades: 92, coverageMs: 29500, buyRatio: 0.8080 }, '120s': { valid: true, tradeAt: recvAt - 447, quoteAt: srcBookAt, trades: 321, coverageMs: 118000, buyRatio: 0.6134 } } },
    mm: { state: 'OBSERVED', eventAt: recvAt - 200, at: recvAt, trades3s: 6, usd3s: 644, flow3s: -0.506, tapeReliable: false, spot: { state: 'UNAVAILABLE', ageMs: null, skewMs: null, reason: 'NO_SPOT_PAIR' } },
    deriv: { fetchedAt: recvAt, oi: { sampleAt: oiSample, fetchedAt: recvAt, delta5mPct: -0.2488 } }
  });
  assert.equal(provDec.book.sourceAt, srcBookAt);
  assert.equal(provDec.book.receivedAt, recvAt);
  assert.equal(provDec.book.sourceAgeMs, 2157);
  assert.equal(provDec.book.deliveryAgeMs, 0);
  assert.equal(provDec.book.sourceToReceiptLagMs, 2157);
  assert.equal(provDec.kartalFlow30s.sourceAt, recvAt - 447);
  assert.equal(provDec.kartalFlow30s.ageMs, 447);
  assert.equal(provDec.kartalFlow120s.sourceAt, recvAt - 447);
  assert.equal(provDec.spot.ageMs, null, 'spot UNAVAILABLE ageMs must stay null, never 0');
  assert.equal(provDec.spot.skewMs, null, 'spot UNAVAILABLE skewMs must stay null, never 0');
  assert.equal(provDec.spot.missingReason, 'NO_SPOT_PAIR');
  assert.equal(provDec.openInterest.sampleAgeMs, 320000);
  assert.equal(provDec.openInterest.fetchAgeMs, 0);

  // 2382 ms later at PRE_ORDER: OI ages MUST advance dynamically by +2382 ms
  const provPre = sp.buildSourceProvenanceManifest({
    stage: 'PRE_ORDER', at: recvAt + 2382,
    deriv: { fetchedAt: recvAt, oi: { sampleAt: oiSample, fetchedAt: recvAt, delta5mPct: -0.2488 } },
    missingReasons: { takerFlow30s: 'NOT_REFETCHED_AT_PRE_ORDER_USE_KARTAL_WS' }
  });
  assert.equal(provPre.openInterest.sampleAgeMs, 320000 + 2382);
  assert.equal(provPre.openInterest.fetchAgeMs, 2382);
  assert.equal(provPre.takerFlow30s.missingReason, 'NOT_REFETCHED_AT_PRE_ORDER_USE_KARTAL_WS');
});

test('R346-4 (ALGO multi-cross sequence): TEST->BREACH->RECLAIM->RE_LOSS->RECLAIM records MULTI_SWEEP_RECLAIMED and exact final-leg duration', () => {
  const t0 = Date.parse('2026-12-20T21:00:00.000Z');
  const lvl = 0.11092;
  // ALGO real multi-crossing: reclaim 10.240, re-loss 10.767, last above 11.995, then back inside!
  const resMulti = sp.evaluateSecondLevelTest({
    side: 'LONG', level: lvl, now: t0 + 13500, tickSize: 0.00001, spreadBps: 2,
    trades: [
      { id: 1, at: t0 + 9500, price: 0.11091 },
      { id: 2, at: t0 + 9800, price: 0.11094 },
      { id: 3, at: t0 + 10240, price: 0.11089 }, // 1st reclaim
      { id: 4, at: t0 + 10767, price: 0.11095 }, // re-loss
      { id: 5, at: t0 + 11995, price: 0.11096 }, // last print beyond
      { id: 6, at: t0 + 12300, price: 0.11088 }, // 2nd reclaim (back inside)
      { id: 7, at: t0 + 12800, price: 0.11087 }
    ]
  });
  assert.equal(resMulti.available, true);
  assert.deepEqual(resMulti.sequence, ['TEST', 'BREACH', 'RECLAIM', 'RE_LOSS', 'RECLAIM']);
  assert.equal(resMulti.state, 'MULTI_SWEEP_RECLAIMED');
  assert.equal(resMulti.firstReclaimAt, t0 + 10240);
  assert.equal(resMulti.reLostAt, t0 + 10767);
  assert.equal(resMulti.lastReclaimAt, t0 + 12300);
  assert.equal(resMulti.reclaimCount, 2);
  assert.equal(resMulti.reLossCount, 1);
  assert.equal(resMulti.holdAfterReclaimMs, 1200);

  // Conditional distant pool remains NOT directly accessible after MULTI_SWEEP_RECLAIMED
  const geo = sp.computeStageBarrierGeometry({
    stage: 'PLAN', side: 'LONG', refPx: 0.11095, stopPx: 0.10945,
    immediateLevel: lvl, closedTest: 'NOT_REACHED', secondLevelTest: resMulti, distantPoolFallbackR: 3.59
  });
  assert.equal(geo.immediateBarrier.cleared, false);
  assert.equal(geo.conditionalDistantTarget.directlyAccessibleNow, false);

  // SHORT mirror: ends beyond -> FAKE_RECLAIM_RELOST
  const resRelost = sp.evaluateSecondLevelTest({
    side: 'SHORT', level: lvl, now: t0 + 13500, tickSize: 0.00001, spreadBps: 2,
    trades: [
      { id: 1, at: t0 + 9800, price: 0.11090 },
      { id: 2, at: t0 + 10240, price: 0.11094 },
      { id: 3, at: t0 + 10767, price: 0.11089 },
      { id: 4, at: t0 + 11995, price: 0.11086 }
    ]
  });
  assert.equal(resRelost.state, 'FAKE_RECLAIM_RELOST');
});

test('R346-5 (ALGO stop request vs execution outcome): STOP_NOT_TIGHTER & local HYBRID_REFEREE_CAP_TIGHTEN never count as stopMoves or 3rd model decision', async () => {
  const home = mkTmp('r346-stop-audit-');
  const dataDir = path.join(home, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  sp.writeConfig(home, { enabled: true, test: true, live: false, jevEnabled: false });
  let now = Date.parse('2026-12-20T21:12:22.703Z');
  let placedStops = 0;
  const bot = sp.createSpartacus({
    root: home, dataDir, clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    transport: {
      async _fetchJson(_m, ep) {
        if (ep.includes('userTrades')) {
          return [
            { id: 1, orderId: 500, symbol: 'ALGOUSDT', side: 'BUY', qty: '3245.8', price: '0.11090', realizedPnl: '0', commission: '0.126', time: now - 700000 },
            { id: 2, orderId: 600, symbol: 'ALGOUSDT', side: 'SELL', qty: '3245.8', price: '0.11113', realizedPnl: '0.7465', commission: '0.1269', time: now + 60000 }
          ];
        }
        return [];
      },
      async placeRunnerStop() { placedStops++; return { ok: true, algoId: 999 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  const lot = {
    id: 'lot-algo-stop', sym: 'ALGOUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'STANDARD', mode: 'TEST', status: 'OPEN',
    openedAt: now - 700000, entryOrderId: '500', entryPrice: 0.11090, origQty: 3245.8, qty: 3245.8,
    curPx: 0.11155, curPct: 0.00586, bestPct: 0.0094, worstPct: -0.0012, slPct: 0.01307,
    stopPx: 0.11114, initialStopPx: 0.10945, stopAlgoId: 701, stopPhase: 'BASABAS', stopMoves: 2, partialDone: true,
    tickSize: 0.00001, lotStep: 0.1, marginQuote: 30, leverage: 12,
    stopHistory: [{ at: now - 200000, actor: 'LOCAL_PROTECTION', from: 0.10945, to: 0.11035, phase: 'YARI_KORUMA', reason: 'KAR_TAKIP' }, { at: now - 100000, actor: 'LOCAL_PROTECTION', from: 0.11035, to: 0.11114, phase: 'BASABAS', reason: 'KAR_TAKIP' }],
    jevManageLog: [{ at: now - 400000, actor: 'JEV_MODEL', isModelDecision: true, action: 'HOLD', applied: false, outcomeReason: 'HOLD', reason: 'THESIS_INTACT' }],
    quoteEvidence: { last: { bid: 0.11155, ask: 0.11156, exchangeAt: now - 20, receivedAt: now - 10, freshnessAt: now - 20 } }
  };
  bot._test.lots.set(lot.id, lot);

  // JEV TIGHTEN_PROFIT (post-partial, real ALGO state) -> calculated floor 0.11114 <= current stop 0.11114 -> STOP_NOT_TIGHTER
  const rModel = await bot.applyJevManage(lot.id, 'TIGHTEN', { now, reason: 'PROFIT_PROTECTION', decision: { choice: 'TIGHTEN_PROFIT', confidence: 0.41, probabilities: { TIGHTEN_PROFIT: 0.41, HOLD_THESIS: 0.30 } }, managementTrace: { requestId: '6b39b419' } });
  assert.equal(rModel.applied, false);
  assert.equal(rModel.reason, 'STOP_NOT_TIGHTER');
  assert.equal(rModel.calculatedStopPx, 0.11114);
  assert.equal(placedStops, 0);

  // Local HYBRID_REFEREE_CAP_TIGHTEN -> NOT a 3rd model decision!
  now += 45000;
  const rLocal = await bot.applyJevManage(lot.id, 'TIGHTEN', { now, reason: 'HYBRID_REFEREE_CAP_TIGHTEN', evidenceRef: 'FREE_COMMITTEE' });
  assert.equal(rLocal.applied, false);
  assert.equal(rLocal.reason, 'STOP_NOT_TIGHTER');
  assert.equal(lot.stopMoves, 2, 'stopMoves must NOT increment on STOP_NOT_TIGHTER');
  assert.equal(lot.lastJev.requestId, '6b39b419', 'local tighten must NOT overwrite lastJev');
  assert.equal(lot.lastLocalProtection.reason, 'HYBRID_REFEREE_CAP_TIGHTEN');

  now += 15000;
  const fin = await bot._test.finalize(lot, 'BORSA');
  assert.equal(fin.jevModelDecisionCount, 2, 'only 2 model decisions (HOLD_THESIS + TIGHTEN_PROFIT)');
  assert.equal(fin.jevAppliedStopMoves, 0, 'failed STOP_NOT_TIGHTER must NOT count as JEV stop move');
  assert.equal(fin.failedOrNoopStopRequests, 2);
});
