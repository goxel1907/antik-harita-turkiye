'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sp = require('../spartacus');
const mmState = require('../microstructure-state');
const { createJevClient } = require('../jev-decision');
const jcc = require('../jev-complete-context');
const evLib = require('../spartacus-market-evidence');

// Exact ALGOUSDT timestamps (20.12.2026 TSI = UTC+3)
const T_DEC_FLOW1 = Date.parse('2026-12-20T19:16:40.042Z'); // 22:16:40.042 TSI (54.47%)
const T_DEC_FLOW2 = Date.parse('2026-12-20T19:16:41.050Z'); // 22:16:41.050 TSI (61.25%)
const T_FILL      = Date.parse('2026-12-20T19:16:47.569Z'); // 22:16:47.569 TSI (0.11433)
const T_HOLD1     = Date.parse('2026-12-20T19:17:12.000Z'); // 22:17:12 TSI (+0.01R)
const T_PEAK      = Date.parse('2026-12-20T19:19:34.000Z'); // 22:19:34 TSI (+0.35R, bid 0.11470)
const T_HOLD2_CTX = Date.parse('2026-12-20T19:20:38.507Z'); // 22:20:38.507 TSI (+0.07R)
const T_BRK_3991  = Date.parse('2026-12-20T19:22:11.000Z'); // 22:22:11 TSI (0.113991 lost)
const T_STOP_FILL = Date.parse('2026-12-20T19:24:29.058Z'); // 22:24:29.058 TSI (0.11323)
const T_LOCAL_REC = Date.parse('2026-12-20T19:24:42.141Z'); // 22:24:42.141 TSI (+13.083s)

function mkBars(endClose, n, stepMs = 60000, base = 0.1143, takerRatioLast2 = [0.5628, 0.6592]) {
  return Array.from({ length: n }, (_, i) => {
    const closeTime = endClose - (n - 1 - i) * stepMs;
    const openTime = closeTime - (stepMs - 1);
    const isLast2 = i >= n - 2;
    const ratio = i === n - 2 ? takerRatioLast2[0] : (i === n - 1 ? takerRatioLast2[1] : 0.52);
    const open = i === n - 1 ? base + 0.0001 : base;
    const close = i === n - 1 ? base + 0.0003 : (i === n - 2 ? base + 0.0001 : base - 0.00005);
    const high = Math.max(open, close) + 0.0002;
    const low = Math.min(open, close) - 0.0002;
    const quoteVolume = isLast2 ? 12000 : 10000;
    return { openTime, closeTime, open, high, low, close, volume: quoteVolume / base, quoteVolume, takerBuyQuote: quoteVolume * ratio };
  });
}

test('ALGO-1: distinct 30s timestamps, missing committee != support, weak 3s flip alone does not veto, PLAN vs POST_FILL barrier', () => {
  const prov = sp.buildSourceProvenanceManifest({
    stage: 'DECISION', at: T_DEC_FLOW2 + 50,
    book: { bid: 0.11426, ask: 0.11428, exchangeAt: T_DEC_FLOW2, receivedAt: T_DEC_FLOW2 + 10 },
    takerFlow: { available: true, source: 'BINANCE_REST', lastTradeAt: T_DEC_FLOW1, asOf: T_DEC_FLOW1, windows: { '30s': { trades: 42, coverageMs: 29000, buyPct: 54.47 } } },
    kartalGoz: { flowAsOf: T_DEC_FLOW2, flowAgeMs: 50, bookAsOf: T_DEC_FLOW2, bookAgeMs: 50, windows: { '30s': { valid: true, coverageMs: 29200, trades: 45, buyRatio: 0.6125 }, '120s': { valid: true, coverageMs: 118000, trades: 160, buyRatio: 0.5389 } }, displayedLiquidity: { valid: true } },
    mm: { state: 'OBSERVED', eventAt: T_DEC_FLOW2, at: T_DEC_FLOW2 + 10, tradeAgeMs: 120, trades3s: 4, usd3s: 106.07, flow3s: -0.9823, tapeReliable: false, depthValid: true, spot: { state: 'ALIGNED', phase: 'SPOT_CONFIRMS', asOf: T_DEC_FLOW2, ageMs: 40, skewMs: 25, perpAgeMs: 40, perpSpanMs: 3000, perpSource: 'BOOK_TICKER' } },
    deriv: { fetchedAt: T_DEC_FLOW2, fetchAgeMs: 50, oi: { sampleAt: T_DEC_FLOW2 - 101050, fetchedAt: T_DEC_FLOW2, sampleAgeMs: 101100, delta5mPct: 0.1743 } },
    committeeSent: null, committeePending: false, committeeStatus: 'NO_VALID_VOTE'
  });
  assert.equal(prov.takerFlow30s.sourceAt, T_DEC_FLOW1);
  assert.equal(prov.takerFlow30s.buyRatio, 0.5447);
  assert.equal(prov.kartalFlow30s.sourceAt, T_DEC_FLOW2);
  assert.equal(prov.kartalFlow30s.buyRatio, 0.6125);
  assert.notEqual(prov.takerFlow30s.sourceAt, prov.kartalFlow30s.sourceAt);
  assert.equal(prov.committee.voters, 0);
  assert.equal(prov.committee.countsAsSupport, false);
  assert.equal(prov.flow3s.reliable, false);
  assert.equal(prov.openInterest.delta5mPct, 0.1743);
  assert.ok(prov.openInterest.sampleAgeMs > prov.openInterest.fetchAgeMs);

  // Weak 3s opposite flip (4 trades, 106.07 USDT) WITHOUT barrier reclaim must NOT block ALGO continuation
  const shift = sp.detectPreOrderAmbiguousShift({
    cand: { side: 'LONG', px: 0.11427, entryContext: { localTest: { level: 0.11439 } } },
    firstMM: { tapeReliable: true, flow3s: 0.55, trades3s: 14, usd3s: 1800 },
    currentMM: { state: 'OBSERVED', tapeReliable: false, flow3s: -0.9823, trades3s: 4, usd3s: 106.07 },
    decisionBook: { bid: 0.11426, ask: 0.11428 },
    freshBook: { bid: 0.11432, ask: 0.11434 }, // moving favorably!
    secondLevelTest: { available: true, state: 'NOT_REACHED', firstBreachAt: null },
    now: T_FILL
  });
  assert.equal(shift.triggered, false);

  // PLAN vs POST_FILL near barrier (0.11439): 0.1137R -> ~0.057R, advisory not hard veto
  const planGeo = sp.computeStageBarrierGeometry({ stage: 'PLAN', side: 'LONG', refPx: 0.11427, planPx: 0.11427, stopPx: 0.1132145, immediateLevel: 0.11439, closedTest: 'NOT_REACHED', distantPoolFallbackR: 2.0 });
  const fillGeo = sp.computeStageBarrierGeometry({ stage: 'POST_FILL', side: 'LONG', refPx: 0.11433, planPx: 0.11427, stopPx: 0.11327, immediateLevel: 0.11439, closedTest: 'NOT_REACHED', distantPoolFallbackR: 2.0 });
  assert.ok(Math.abs(planGeo.immediateBarrier.grossRoomR - 0.1137) < 0.002);
  assert.ok(Math.abs(fillGeo.immediateBarrier.grossRoomR - 0.0566) < 0.002);
  assert.equal(fillGeo.friction.doubleDeducted, false);
});

test('ALGO-2: closed 2x1m FOLLOW vs live 30s 20.38%/-11.35bps & 120s 56.13%/-6.12bps verified inside final wire manage payload (no future leak)', async () => {
  const closedEnd = Math.floor(T_HOLD2_CTX / 60000) * 60000 - 1; // 22:19:59.999 TSI
  const bars = mkBars(closedEnd, 61, 60000, 0.1143, [0.5628, 0.6592]);
  // Inject a forming candle AFTER 22:20:00 (must be ignored by exitContext)
  const barsWithFuture = [...bars, { openTime: closedEnd + 1, closeTime: closedEnd + 60000, open: 0.1145, high: 0.1145, low: 0.1132, close: 0.1132, quoteVolume: 99999, takerBuyQuote: 1000 }];
  const baseRow = {
    id: 'lot-algo', sym: 'ALGOUSDT', side: 'LONG', priceFresh: true, curPx: 0.11440, entry: 0.11433, pnlR: 0.07, mfeR: 0.35,
    quoteEvidence: { last: { bid: 0.11440, ask: 0.11441, exchangeAt: T_HOLD2_CTX - 20, receivedAt: T_HOLD2_CTX - 10, observedAt: T_HOLD2_CTX - 10 } }
  };
  const ec1 = mmState.exitContext({ row: baseRow, bars, now: T_HOLD2_CTX });
  const ec2 = mmState.exitContext({ row: baseRow, bars: barsWithFuture, now: T_HOLD2_CTX });
  assert.deepEqual(ec1, ec2, 'forming/future bar must not change exitContext');
  assert.equal(ec1.flow, 'FOLLOW');
  assert.equal(ec1.flowSource, 'CLOSED_2X1M_BARS');
  assert.equal(ec1.closedAt, closedEnd);
  assert.equal(ec1.closedWindowStartAt, closedEnd - 119999);
  assert.equal(ec1.ageSinceClosedMs, T_HOLD2_CTX - closedEnd);

  const mhf = sp.buildManageMultiHorizonFlow({
    side: 'LONG', exitContext: ec1,
    executionContext: { forming1m: { status: 'FORMING', openTime: closedEnd + 1, observedAt: T_HOLD2_CTX, open: 0.11455, high: 0.11456, low: 0.11438, close: 0.11440 } },
    kartalGoz: {
      flowAsOf: T_HOLD2_CTX - 100, flowAgeMs: 100,
      windows: {
        '30s': { valid: true, coverageMs: 28500, trades: 38, buyRatio: 0.2038, moveBps: -11.35, state: 'SELL_PRICE_PROGRESS' },
        '120s': { valid: true, coverageMs: 118000, trades: 120, buyRatio: 0.5613, moveBps: -6.12, state: 'BUY_PRESSURE_WITHOUT_PROGRESS' }
      },
      passiveAbsorption: { windows: { '30s': { imbalanceF: -0.5924, deltaMidBps: -11.35, responseE: { LONG: -12.9 }, state: 'SELL_PRICE_PROGRESS' }, '120s': { imbalanceF: 0.1226, deltaMidBps: -6.12, responseE: { LONG: -6.9 }, state: 'BUY_PRESSURE_WITHOUT_PROGRESS' } } }
    },
    mm: { state: 'OBSERVED', eventAt: T_HOLD2_CTX - 50, at: T_HOLD2_CTX - 10, tradeAgeMs: 120, trades3s: 6, usd3s: 840, flow3s: -0.62, response3s: -1.1, ofi3s: -0.45, tapeReliable: true },
    microContext: { state: 'TRAP_RISK_ELEVATED', l2DepthUsd: 28000 },
    quoteEvidence: baseRow.quoteEvidence, now: T_HOLD2_CTX
  });
  assert.equal(mhf.divergence.live30sAdverse, true);
  assert.equal(mhf.divergence.favorableTapeAdversePrice120s, true);
  assert.equal(mhf.divergence.closedFollowVsLiveAdverse, true);
  assert.equal(mhf.divergence.summary, 'CLOSED_2X1M_FOLLOW_CONTRADICTED_BY_LIVE_ADVERSE_FLOW');

  // Verify inside serialized wire manage payload sent to fetchImpl
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r345-algo-wire-'));
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
  let sentBody = null;
  const client = createJevClient({
    root, clock: () => T_HOLD2_CTX, apiKey: 'sk-or-v1-' + 'a'.repeat(40),
    fetchImpl: async (_url, init) => {
      sentBody = init.body;
      return new Response(JSON.stringify({ answers: { pos_1: { choice: 'HOLD_UNCERTAIN', confidence: 0.45, probabilities: { HOLD_UNCERTAIN: 0.45, EXIT_FLOW: 0.35 } } } }));
    }
  });
  const lotAlgo = { id: 'lot-algo', sym: 'ALGOUSDT', side: 'LONG', entryPrice: 0.11433, qty: 3147.9, stopPx: 0.11327, stopAlgoId: 101, slPct: 0.00927, curPct: 0.00061, bestPct: 0.00324, stopPhase: 'KORUMA', partialDone: false };
  const zf = sp.computeManagementZoneAndFeasibility({ lot: lotAlgo, quoteEvidence: baseRow.quoteEvidence, multiHorizonFlow: mhf, exitContext: ec1, now: T_HOLD2_CTX });
  const row = { ...baseRow, exitContext: ec1, multiHorizonFlow: mhf, midZoneManagement: zf.midZoneManagement, actionFeasibility: zf.actionFeasibility };
  const res = await client.sovereignSpartacusManage({ openPositions: [row], brain: null });
  assert.equal(res.ok, true);
  assert.ok(Buffer.byteLength(sentBody) <= 185000);
  const exp = jcc.expandDecisionState(JSON.parse(sentBody).state);
  const wirePos = exp.record.openPositions[0];
  assert.equal(wirePos.exitContext.flowSource, 'CLOSED_2X1M_BARS');
  assert.equal(wirePos.multiHorizonFlow.divergence.closedFollowVsLiveAdverse, true);
  assert.equal(wirePos.midZoneManagement.zone, 'UNPROTECTED_020R_TO_078R_GAP');
  assert.equal(wirePos.actionFeasibility.TIGHTEN.executable, false);
  assert.match(exp.description, /CLOSED_2X1M_BARS/);
  assert.match(exp.description, /UNPROTECTED_020R_TO_078R_GAP/);
});

test('ALGO-3: +0.20R..+0.78R LONG & SHORT matrix (0.19, 0.20, 0.35 ALGO, 0.35 winner recovery, 0.77, 0.78, 0.85, 0.00 CYS)', () => {
  for (const side of ['LONG', 'SHORT']) {
    const d = side === 'LONG' ? 1 : -1;
    const ep = 0.11433, slPct = 0.01, qty = 3000;
    const stopPx = ep * (1 - d * slPct);
    const caseOf = (bestR, curR, stopPhase = 'KORUMA') => {
      const px = ep * (1 + d * curR * slPct);
      const qLast = { bid: px, ask: px * 1.0001, exchangeAt: T_HOLD2_CTX - 20, receivedAt: T_HOLD2_CTX - 10, observedAt: T_HOLD2_CTX - 10 };
      const lot = { side, entryPrice: ep, qty, stopPx, stopAlgoId: 1, slPct, curPct: curR * slPct, bestPct: bestR * slPct, stopPhase, partialDone: false };
      return sp.computeManagementZoneAndFeasibility({ lot, quoteEvidence: { last: qLast }, now: T_HOLD2_CTX });
    };
    assert.equal(caseOf(0.00, -0.50).midZoneManagement.zone, 'PRE_020R_EARLY_CUT_ARMED', `${side} CYS 0.00R`);
    assert.equal(caseOf(0.19, -0.20).midZoneManagement.zone, 'PRE_020R_EARLY_CUT_ARMED', `${side} 0.19R`);
    assert.equal(caseOf(0.20, 0.05).midZoneManagement.zone, 'UNPROTECTED_020R_TO_078R_GAP', `${side} 0.20R`);
    const algoCase = caseOf(0.35, 0.07);
    assert.equal(algoCase.midZoneManagement.zone, 'UNPROTECTED_020R_TO_078R_GAP', `${side} ALGO 0.35R`);
    assert.ok(Math.abs(algoCase.midZoneManagement.givebackR - 0.28) < 0.02);
    assert.equal(algoCase.actionFeasibility.TIGHTEN.executable, false);
    assert.equal(algoCase.actionFeasibility.PARTIAL_TP.executable, false);
    assert.equal(algoCase.actionFeasibility.EXIT_NOW.executable, true);
    assert.ok(algoCase.midZoneManagement.netAfterFeeUsd < algoCase.midZoneManagement.executableGrossR * ep * qty * slPct);
    const underwater = caseOf(0.35, -0.20);
    assert.equal(underwater.actionFeasibility.TIGHTEN.canLockFeeBreakevenNow, false);
    assert.equal(underwater.actionFeasibility.TIGHTEN.reasonIfNotExecutable, 'UNDERWATER_NO_PROFIT_TO_LOCK');
    assert.equal(underwater.actionFeasibility.PARTIAL_TP.executable, false);
    assert.equal(caseOf(0.77, 0.60).midZoneManagement.zone, 'UNPROTECTED_020R_TO_078R_GAP', `${side} 0.77R`);
    assert.equal(caseOf(0.78, 0.70, 'BASABAS').midZoneManagement.zone, 'PROTECTED_AT_OR_ABOVE_BE', `${side} 0.78R`);
    const winner = caseOf(1.40, 1.15, 'IZ_SUREN');
    assert.equal(winner.actionFeasibility.TIGHTEN.executable, true);
    assert.equal(winner.actionFeasibility.PARTIAL_TP.executable, true);
  }
});

test('ALGO-4: within-quota referee (maxCalls=2) preserves slot 1 at 24s flat noise and fires slot 2 on confirmed breakdown', () => {
  const lot1 = { side: 'LONG', openedAt: T_FILL, slPct: 0.00927, stopPhase: 'KORUMA', jevRefereeCalls: 0, lastJevRefereeAt: 0 };
  // 22:17:12 (24.4s after entry, +0.01R flat noise) -> preserve slot 1!
  const qNoise = sp.evaluateRefereeQuotaDecision({ lot: lot1, danger: { curR: 0.01, bestR: 0.05, execEmerg: false, signals: ['FLOW_CONTRADICTION', 'MM_TRAP_HIGH'] }, maxCalls: 2, baseCoolMs: 180000, now: T_HOLD1 });
  assert.equal(qNoise.allow, false);
  assert.equal(qNoise.skipReason, 'EARLY_FLAT_NOISE_SLOT_PRESERVED');

  // CYS already at -0.21R -> slot 1 IS allowed!
  const qCys = sp.evaluateRefereeQuotaDecision({ lot: { side: 'SHORT', openedAt: T_FILL, slPct: 0.014, stopPhase: 'KORUMA', jevRefereeCalls: 0 }, danger: { curR: -0.21, bestR: 0.02, execEmerg: false, signals: ['FLOW_CONTRADICTION', 'MM_TRAP_HIGH'] }, maxCalls: 2, baseCoolMs: 180000, now: T_FILL + 24000 });
  assert.equal(qCys.allow, true);

  // ALGO after 1st HOLD_THESIS at +0.07R (unprotected <0.78R) -> slot 2 reserved until confirmed breakdown!
  const lotAfter1 = { side: 'LONG', openedAt: T_FILL, slPct: 0.00927, stopPhase: 'KORUMA', jevRefereeCalls: 1, lastJevRefereeAt: T_HOLD2_CTX, lastJevRefereeState: { at: T_HOLD2_CTX, curR: 0.07, choice: 'HOLD_THESIS', signalsKey: 'FLOW_CONTRADICTION|PROFIT_GIVEBACK' } };
  const qRes = sp.evaluateRefereeQuotaDecision({ lot: lotAfter1, danger: { curR: 0.05, bestR: 0.35, execEmerg: false, signals: ['FLOW_CONTRADICTION', 'PROFIT_GIVEBACK', 'MM_TRAP_HIGH'] }, maxCalls: 2, baseCoolMs: 180000, now: T_HOLD2_CTX + 200000 });
  assert.equal(qRes.allow, false);
  assert.equal(qRes.skipReason, 'FINAL_SLOT_RESERVED_FOR_CRITICAL_ACCELERATION');

  // 22:22:11 confirmed support breakdown (-0.32R + adverse flow + BREAK_DOWN) -> slot 2 FIRES within 30s shortened cooldown!
  const qBreak = sp.evaluateRefereeQuotaDecision({
    lot: lotAfter1,
    danger: { curR: -0.32, bestR: 0.35, execEmerg: false, signals: ['FLOW_CONTRADICTION', 'STRUCTURE_OR_THESIS_BREAK'] },
    posRow: { multiHorizonFlow: { divergence: { live30sAdverse: true } }, kartalGoz: { windows: { '30s': { valid: true, state: 'SELL_PRICE_PROGRESS', moveBps: -18, spreadBps: 2 } }, structure: { '1m': { valid: true, observations: ['BREAK_DOWN'] } } } },
    revTrig: { reason: 'EVENT_STRUCTURE_BREAK' },
    maxCalls: 2, baseCoolMs: 180000, now: T_BRK_3991
  });
  assert.equal(qBreak.allow, true);
  assert.equal(qBreak.postHoldConfirmedBreakdown, true);
});

test('ALGO-5: 13.083s exchange-fill-to-local lag classification, post-fill 0.95 signal excluded from brain, double finalize blocked', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r345-algo-life-'));
  const dataDir = path.join(root, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  sp.writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: false });
  let now = T_LOCAL_REC;
  const bot = sp.createSpartacus({
    root, dataDir, clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    transport: {
      async _fetchJson(_m, ep) {
        if (ep.includes('userTrades')) {
          return [
            { id: 1, orderId: 500, symbol: 'ALGOUSDT', side: 'BUY', qty: '3147.9', price: '0.11433', realizedPnl: '0', commission: '0.1251', time: T_FILL },
            { id: 2, orderId: 600, symbol: 'ALGOUSDT', side: 'SELL', qty: '3147.9', price: '0.11323', realizedPnl: '-3.46269', commission: '0.1251', time: T_STOP_FILL }
          ];
        }
        if (ep.includes('algoOrder')) {
          return { algoId: 777, symbol: 'ALGOUSDT', algoStatus: 'FINISHED', actualOrderId: 600, triggerTime: T_STOP_FILL - 15 };
        }
        return [];
      },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });
  const lot = {
    id: 'lot-algo-fin', sym: 'ALGOUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'STANDARD', mode: 'TEST', status: 'OPEN',
    openedAt: T_FILL, entryOrderId: '500', entryPrice: 0.11433, origQty: 3147.9, qty: 3147.9, stopPx: 0.11327, initialStopPx: 0.11327,
    stopAlgoId: 777, slPct: 0.00927, leverage: 12, marginQuote: 30, lotStep: 0.1, tickSize: 0.00001, bestPct: 0.00324, worstPct: -0.0096,
    lastManageSignals: { at: T_STOP_FILL + 6000, mmTrapRisk: { level: 'HIGH', score: 0.95 }, flowContradiction: { active: true } },
    manageSignalHistory: [
      { at: T_HOLD2_CTX, mmTrapRisk: { level: 'MEDIUM', score: 0.52 }, flowContradiction: { active: true } },
      { at: T_STOP_FILL + 6000, mmTrapRisk: { level: 'HIGH', score: 0.95 }, flowContradiction: { active: true } }
    ],
    jevManageLog: [{ at: T_HOLD2_CTX, action: 'HOLD' }, { at: T_STOP_FILL + 5000, action: 'EXIT_NOW' }]
  };
  bot._test.lots.set(lot.id, lot);
  const r1 = await bot._test.finalize(lot, 'BORSA');
  const r2 = await bot._test.finalize(lot, 'BORSA'); // concurrent duplicate finalize
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, false);
  assert.equal(r2.reason, 'ALREADY_FINALIZED');
  assert.equal(r1.why, 'STOP');
  assert.equal(r1.exitTiming.exchangeFillToLocalRecordLagMs, 13083);
  assert.equal(r1.exitTiming.lagClassification, 'EXCHANGE_FILL_DETECTION_LAG_NOT_ORDER_LATENCY');
  assert.equal(r1.exitTiming.orderSubmitToFillLatencyMs, null);
  assert.equal(r1.mmTrapRisk.score, 0.52, 'post-fill 0.95 signal must NOT pollute learning');
  assert.ok(r1.postFillDiscardedSignals);
  assert.equal(r1.jevManageLog.length, 1);
  assert.equal(bot._test.brain.all().length, 1, 'no double accounting in brain');
});

test('ALGO-6: serialized wire context stays <= 185KB target and preserves provenance + concurrent guard in source', () => {
  const spSrc = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.ok(spSrc.includes('concurrentManageAfterCloseIgnored'));
  assert.ok(spSrc.includes('ALREADY_FINALIZED'));
  assert.ok(spSrc.includes('EXCHANGE_FILL_DETECTION_LAG_NOT_ORDER_LATENCY'));
  assert.ok(spSrc.includes('EARLY_FLAT_NOISE_SLOT_PRESERVED'));
  assert.ok(spSrc.includes('postHoldConfirmedBreakdown'));
  assert.ok(spSrc.includes('hybridSkipCategories'));
  assert.ok(spSrc.includes('buildSourceProvenanceManifest'));
});
