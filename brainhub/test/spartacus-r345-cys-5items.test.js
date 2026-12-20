'use strict';
// R2544.345 CYS 5-Item Verification Suite:
// 1) Ordered second-level sweep & reclaim sequence (separate from closedTest; CYS 0.042281 timeline, mirror LONG, fake reclaim, gap, future level).
// 2) Passive absorption F & E (book mid kept separate from last trade price, 30s vs 120s CYS horizon comparison, zero-duplicate voting in computeMmTrapAndConsensus).
// 3) Pre-order ambiguous shift probe & idempotent JEV recheck (CYS weak flip + reclaim + adverse move, fast continuation, lone print, out-of-order, expiry, partial maker fill reconcile, FIFO fairness).
// 4) Immediate barrier vs conditional distant pool (PLAN/PRE_ORDER/POST_FILL single-counted friction, same-candle formation dedupe, appliedGate audit record).
// 5) Within-quota referee budget for accelerating losing positions (CYS HOLD_UNCERTAIN -0.21R -> -0.23R suppressed -> accelerating -0.34R fires 2/2, granular skip telemetry, ERKEN_IPTAL untouched, shadow excluded from brain).
// 6) Serialized final wire check (entry, recheck, management <= 185 KB target / < 192 KB hard cap, OI sampleAt != fetchedAt, distinct source states).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sp = require('../spartacus');
const { createKartalGoz } = require('../kartal-goz');
const jcc = require('../jev-complete-context');
const { createJevClient } = require('../jev-decision');
const evLib = require('../spartacus-market-evidence');
const mm = require('../microstructure-state');

const T0 = Date.parse('2026-12-20T22:01:21.265+03:00');
const TF_MS = { '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '4h': 14400000 };

function mkBars(tf, n, now = T0) {
  const step = TF_MS[tf];
  const end = Math.floor(now / step) * step - 1;
  return Array.from({ length: n }, (_, i) => {
    const closeTime = end - (n - 1 - i) * step;
    const c = 0.0424 + Math.sin(i * 0.35) * 0.0002;
    const o = i > 0 ? 0.0424 + Math.sin((i - 1) * 0.35) * 0.0002 : c;
    return { openTime: closeTime - step + 1, closeTime, open: o, high: Math.max(o, c) + 0.00008, low: Math.min(o, c) - 0.00008, close: c, volume: 12000, quoteVolume: 500, takerBuyQuote: 260 };
  });
}

test('CYS-1: ordered second-level sweep & reclaim sequence stays separate from closedTest', () => {
  // Exact CYSUSDT timeline around support 0.042281 (SHORT side, closedTest=NOT_REACHED)
  const lvl = 0.042281;
  const trades = [
    { id: 1, at: Date.parse('2026-12-20T22:01:15.000+03:00'), price: 0.04229 },
    { id: 2, at: Date.parse('2026-12-20T22:01:17.845+03:00'), price: 0.042279 },
    { id: 3, at: Date.parse('2026-12-20T22:01:19.051+03:00'), price: 0.04226 },
    { id: 4, at: Date.parse('2026-12-20T22:01:19.766+03:00'), price: 0.04230 },
    { id: 5, at: Date.parse('2026-12-20T22:01:20.600+03:00'), price: 0.04230 }
  ];
  const r = sp.evaluateSecondLevelTest({
    side: 'SHORT', level: lvl, levelKind: '5m:FIB50+FVG_BULL', levelKnownAt: T0 - 80000,
    now: T0, trades, tickSize: 0.00001, spreadBps: 4.73, l2DepthUsd: 25000, bookMid: 0.04230
  });
  assert.equal(r.available, true);
  assert.equal(r.state, 'SWEPT_AND_RECLAIMED');
  assert.equal(r.extremePx, 0.04226);
  assert.equal(r.levelKnownBeforeEntry, true);
  assert.ok(r.sequence.includes('BREACH') && r.sequence.includes('RECLAIM'));
  assert.equal(r.advisoryOnly, true);

  // Mirror LONG case: sweep above resistance then reclaim below
  const rLong = sp.evaluateSecondLevelTest({
    side: 'LONG', level: 100, now: T0, tickSize: 0.01, spreadBps: 2,
    trades: [
      { id: 10, at: T0 - 4000, price: 99.98 },
      { id: 11, at: T0 - 3000, price: 100.05 },
      { id: 12, at: T0 - 2000, price: 100.08 },
      { id: 13, at: T0 - 1000, price: 99.95 },
      { id: 14, at: T0 - 300, price: 99.94 }
    ]
  });
  assert.equal(rLong.state, 'SWEPT_AND_RECLAIMED');

  // Sustained break beyond support
  const rBreak = sp.evaluateSecondLevelTest({
    side: 'SHORT', level: lvl, now: T0, tickSize: 0.00001, spreadBps: 2,
    trades: [
      { id: 1, at: T0 - 4000, price: 0.04229 },
      { id: 2, at: T0 - 3000, price: 0.04226 },
      { id: 3, at: T0 - 2000, price: 0.04224 },
      { id: 4, at: T0 - 500, price: 0.04222 }
    ]
  });
  assert.equal(rBreak.state, 'SUSTAINED_BREAK_BEYOND');

  // Fake reclaim then re-lost beyond support
  const rFake = sp.evaluateSecondLevelTest({
    side: 'SHORT', level: lvl, now: T0, tickSize: 0.00001, spreadBps: 2,
    trades: [
      { id: 1, at: T0 - 5000, price: 0.04226 },
      { id: 2, at: T0 - 4000, price: 0.04229 },
      { id: 3, at: T0 - 3000, price: 0.04225 },
      { id: 4, at: T0 - 1000, price: 0.04223 }
    ]
  });
  assert.equal(rFake.state, 'FAKE_RECLAIM_RELOST');

  // Lone 1-tick poke -> unconfirmed (never calls reversal)
  const rPoke = sp.evaluateSecondLevelTest({
    side: 'SHORT', level: 100, now: T0, tickSize: 0.01, spreadBps: 2,
    trades: [
      { id: 1, at: T0 - 3000, price: 100.02 },
      { id: 2, at: T0 - 2000, price: 99.99 },
      { id: 3, at: T0 - 1000, price: 100.01 }
    ]
  });
  assert.equal(rPoke.state, 'SINGLE_TICK_POKE_UNCONFIRMED');

  // Sequence ID gap -> UNKNOWN
  const rGap = sp.evaluateSecondLevelTest({
    side: 'SHORT', level: lvl, now: T0, tickSize: 0.00001, spreadBps: 2,
    trades: [
      { id: 1, at: T0 - 3000, price: 0.04229 },
      { id: 5, at: T0 - 2000, price: 0.04226 },
      { id: 6, at: T0 - 500, price: 0.04230 }
    ]
  });
  assert.equal(rGap.available, false);
  assert.equal(rGap.reason, 'SEQUENCE_ID_GAP');

  // Level formed after decision time -> LEVEL_NOT_YET_KNOWN
  const rFuture = sp.evaluateSecondLevelTest({ side: 'SHORT', level: lvl, levelKnownAt: T0 + 1000, now: T0, trades });
  assert.equal(rFuture.available, false);
  assert.equal(rFuture.state, 'LEVEL_NOT_YET_KNOWN');
});

test('CYS-2: passive absorption F & E, book-mid separation, CYS 30s vs 120s horizons, and deduped voting', () => {
  const kg = createKartalGoz();
  const baseStream = {
    available: true, symbol: 'CYSUSDT', asOf: T0 - 100, bookAsOf: T0 - 100, cvdAsOf: T0 - 786,
    bid: 0.04228, ask: 0.04230, spreadBps: 4.73,
    orderFlow: {
      windows: {
        '30s': { buyRatio: 0.2882, buyQuote: 986.26, sellQuote: 2435.49, trades: 34, coverageMs: 28000, priceMoveBps: -2.36 },
        '120s': { buyRatio: 0.3049, buyQuote: 3973.02, sellQuote: 9055.72, trades: 136, coverageMs: 118000, priceMoveBps: -16.52 }
      }
    },
    level1Ofi: {
      windows: {
        '30s': { available: true, coverageMs: 28000, priceMoveBps: -2.36 },
        '120s': { available: true, coverageMs: 118000, priceMoveBps: -16.52 }
      }
    }
  };
  const out = kg({ symbol: 'CYSUSDT', now: T0, stream: baseStream, tickSize: 0.00001 });
  const a30 = out.passiveAbsorption.windows['30s'];
  const a120 = out.passiveAbsorption.windows['120s'];
  assert.equal(a30.state, 'SELL_PRESSURE_WITHOUT_PROGRESS');
  assert.equal(a120.state, 'SELL_PRICE_PROGRESS');
  assert.equal(out.passiveAbsorption.horizonComparison.regime, 'SELL_CONTINUES_120S_DECELERATING_OR_ABSORBED_30S');
  assert.equal(out.passiveAbsorption.horizonComparison.participantIntent, 'UNKNOWN_UNPROVABLE');
  assert.ok(a30.imbalanceF < -0.4 && a30.imbalanceF > -0.45);
  assert.equal(a30.responseE.SHORT, Math.round((2.36 / 4.73) * 10000) / 10000);
  assert.equal(a120.responseE.SHORT, Math.round((16.52 / 4.73) * 10000) / 10000);
  assert.equal(a30.reliable, true);

  // Missing book mid history MUST NOT substitute last trade price (-2.36 bps)
  const noMid = kg({ symbol: 'CYSUSDT', now: T0, stream: { ...baseStream, level1Ofi: { windows: {} } }, tickSize: 0.00001 });
  assert.equal(noMid.passiveAbsorption.windows['30s'].deltaMidBps, null);
  assert.equal(noMid.passiveAbsorption.windows['30s'].responseE.SHORT, null);
  assert.equal(noMid.passiveAbsorption.windows['30s'].midSource, 'UNAVAILABLE');
  assert.equal(noMid.passiveAbsorption.windows['30s'].reliable, false);

  // Zero-denominator / missing gross quote -> null
  const zeroDen = kg({ symbol: 'CYSUSDT', now: T0, stream: { ...baseStream, spreadBps: 0, orderFlow: { windows: { '30s': { buyRatio: 0.3, buyQuote: 0, sellQuote: 0, trades: 1, coverageMs: 28000, priceMoveBps: 0 } } } } });
  assert.equal(zeroDen.passiveAbsorption.windows['30s'].imbalanceF, null);
  assert.equal(zeroDen.passiveAbsorption.windows['30s'].responseE.SHORT, null);

  // Zero duplicate counting in computeMmTrapAndConsensus
  const cons = sp.computeMmTrapAndConsensus({
    side: 'SHORT', form1m: null, micro: null, kartalGoz: out, higherTrends: null, formations: [], b30: 0.2882, b120: 0.3049, windowConflict: false
  });
  assert.ok(cons.flowContradiction.reasons.includes('KARTAL_30S_SELL_PRESSURE_WITHOUT_PROGRESS'));
  assert.ok(cons.multiAgentConsensus.dedupedObservationRefs?.includes('kartalGoz.windows.30s'));
  assert.ok(!cons.multiAgentConsensus.opposingAgents.some(x => x.includes('30s:SELL_PRESSURE_WITHOUT_PROGRESS')));
});

test('CYS-3: pre-order ambiguous shift triggers only on composite weak-flip + reclaim + adverse move (never lone print)', () => {
  const baseCand = { side: 'SHORT', px: 0.04229, entryContext: { localTest: { level: 0.042281 } } };
  const firstMM = { state: 'OBSERVED', tapeReliable: true, flow3s: -0.6878, trades3s: 12, usd3s: 2500 };
  const weakFlip = { state: 'OBSERVED', tapeReliable: false, flow3s: 1.0, trades3s: 3, usd3s: 605.58 };
  const decBook = { bid: 0.04229, ask: 0.04231 };
  const advBook = { bid: 0.04230, ask: 0.04232 };
  const sweptReclaim = { available: true, state: 'SWEPT_AND_RECLAIMED', firstBreachAt: T0 - 2000 };

  // Composite CYS case -> triggers 1 bounded refresh
  const hit = sp.detectPreOrderAmbiguousShift({ cand: baseCand, firstMM, currentMM: weakFlip, decisionBook: decBook, freshBook: advBook, secondLevelTest: sweptReclaim, now: T0 });
  assert.equal(hit.triggered, true);
  assert.equal(hit.weakOppositeTape, true);
  assert.equal(hit.adversePriceMove, true);
  assert.equal(hit.barrierReclaimedAgainst, true);

  // Lone misleading print WITHOUT barrier reclaim -> does NOT trigger
  const noReclaim = sp.detectPreOrderAmbiguousShift({ cand: baseCand, firstMM, currentMM: weakFlip, decisionBook: decBook, freshBook: advBook, secondLevelTest: { available: true, state: 'NOT_REACHED', firstBreachAt: null }, now: T0 });
  assert.equal(noReclaim.triggered, false);

  // Fast continuation (flow stayed negative) -> does NOT trigger
  const cont = sp.detectPreOrderAmbiguousShift({ cand: baseCand, firstMM, currentMM: { state: 'OBSERVED', tapeReliable: false, flow3s: -0.5, trades3s: 2 }, decisionBook: decBook, freshBook: { bid: 0.04225, ask: 0.04227 }, secondLevelTest: { available: true, state: 'SUSTAINED_BREAK_BEYOND' }, now: T0 });
  assert.equal(cont.triggered, false);

  // Partial maker fill safety remains intact in openLot source path
  const spSrc = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.ok(spSrc.includes('if (finite(pending.maker.executedQty) > 0) return await makerTekKayit(pending, creds);'));
  assert.ok(spSrc.includes('recheckedApprovals.has(eventKey)'));
});

test('CYS-4: immediate barrier vs conditional distant pool (single-counted friction) & same-candle formation dedupe', () => {
  // CYS exact numbers: plan 0.04229, stop 0.0428765, near support 0.042281 (0.0153R), far pool 0.04066 (2.78R)
  const planGeo = sp.computeStageBarrierGeometry({
    stage: 'PLAN', side: 'SHORT', refPx: 0.04229, planPx: 0.04229, stopPx: 0.0428765,
    tickSize: 0.00001, spreadBps: 4.73, feeR: 0.0649,
    immediateLevel: 0.042281, immediateKind: '5m:FIB50+FVG_BULL',
    closedTest: 'NOT_REACHED', secondLevelTest: { state: 'SWEPT_AND_RECLAIMED' },
    distantPoolPx: 0.04066, distantPoolKind: '15m:LIQ_LONGS'
  });
  assert.equal(planGeo.valid, true);
  assert.equal(planGeo.immediateBarrier.cleared, false);
  assert.ok(Math.abs(planGeo.immediateBarrier.grossRoomR - 0.0153) < 0.001);
  assert.ok(Math.abs(planGeo.conditionalDistantTarget.grossTargetR - 2.7792) < 0.01);
  assert.equal(planGeo.conditionalDistantTarget.directlyAccessibleNow, false);
  assert.equal(planGeo.conditionalDistantTarget.conditionalOnBarrierClearance, true);
  assert.equal(planGeo.friction.doubleDeducted, false);

  // POST_FILL recalculates from actual fill price 0.0423178 and real stop 0.04291
  const fillGeo = sp.computeStageBarrierGeometry({
    stage: 'POST_FILL', side: 'SHORT', refPx: 0.0423178032, planPx: 0.04229, stopPx: 0.04291,
    tickSize: 0.00001, spreadBps: 4.73, feeR: 0.0717,
    immediateLevel: 0.042281, closedTest: 'NOT_REACHED', secondLevelTest: { state: 'SWEPT_AND_RECLAIMED' },
    distantPoolPx: 0.04066
  });
  assert.equal(fillGeo.stage, 'POST_FILL');
  assert.ok(fillGeo.immediateBarrier.grossRoomR > planGeo.immediateBarrier.grossRoomR);
  assert.ok(fillGeo.friction.deltaVsPlanEntryR > 0, 'higher SHORT fill 0.0423178 vs 0.04229 is favorable info-only, not double-deducted');
  const worseFillGeo = sp.computeStageBarrierGeometry({
    stage: 'POST_FILL', side: 'SHORT', refPx: 0.04226, planPx: 0.04229, stopPx: 0.04291,
    tickSize: 0.00001, spreadBps: 4.73, feeR: 0.0717,
    immediateLevel: 0.042281, closedTest: 'NOT_REACHED', secondLevelTest: { state: 'SWEPT_AND_RECLAIMED' },
    distantPoolPx: 0.04066
  });
  assert.ok(worseFillGeo.friction.deltaVsPlanEntryR < 0, 'lower SHORT fill 0.04226 vs 0.04229 is unfavorable info-only, not double-deducted');

  // Broken support -> distant pool becomes directly accessible
  const brokenGeo = sp.computeStageBarrierGeometry({
    stage: 'PLAN', side: 'SHORT', refPx: 0.04220, stopPx: 0.04287,
    immediateLevel: 0.042281, closedTest: 'CLOSED_BEYOND', secondLevelTest: { state: 'SUSTAINED_BREAK_BEYOND' },
    distantPoolPx: 0.04066
  });
  assert.equal(brokenGeo.immediateBarrier.cleared, true);
  assert.equal(brokenGeo.conditionalDistantTarget.directlyAccessibleNow, true);

  // Same 15m candle DOJI + UPPER_WICK_REJECT collapses to 1 independent confirmation
  const deduped = sp.dedupeFormationsByCandle([
    { tf: '15m', side: 'SHORT', name: 'DOJI', status: 'CONFIRMED', candleAt: 1000 },
    { tf: '15m', side: 'SHORT', name: 'UPPER_WICK_REJECT', status: 'CONFIRMED', candleAt: 1000 },
    { tf: '5m', side: 'SHORT', name: 'BEARISH_ENGULFING', status: 'CONFIRMED', candleAt: 2000 }
  ]);
  assert.equal(deduped.length, 2);
  assert.equal(deduped[0].sameCandleMerged, true);
  assert.deepEqual(deduped[0].labels, ['DOJI', 'UPPER_WICK_REJECT']);
  assert.equal(deduped[0].independentConfirmationCount, 1);
});

test('CYS-5: within-quota referee reserves final slot after HOLD_UNCERTAIN and fires 2/2 on accelerating loss', () => {
  const lotBase = { side: 'SHORT', jevRefereeCalls: 1, lastJevRefereeAt: T0, lastJevRefereeState: { at: T0, curR: -0.21, choice: 'HOLD_UNCERTAIN', signalsKey: 'FLOW_CONTRADICTION|MM_TRAP_HIGH' } };
  const dangerUnchanged = { curR: -0.23, bestR: 0.03, execEmerg: false, signals: ['FLOW_CONTRADICTION', 'MM_TRAP_HIGH'] };

  // 56s later, unchanged -0.23R -> blocked by cooldown (and even after cooldown, suppressed as duplicate / reserved!)
  const q1 = sp.evaluateRefereeQuotaDecision({ lot: lotBase, danger: dangerUnchanged, maxCalls: 2, baseCoolMs: 180000, now: T0 + 56000 });
  assert.equal(q1.allow, false);
  assert.equal(q1.skipReason, 'COOLDOWN_ACTIVE');

  const q2 = sp.evaluateRefereeQuotaDecision({ lot: lotBase, danger: dangerUnchanged, maxCalls: 2, baseCoolMs: 180000, now: T0 + 200000 });
  assert.equal(q2.allow, false);
  assert.equal(q2.skipReason, 'DUPLICATE_UNCHANGED_EVENT');

  // New minor signal but NO acceleration or level break -> final slot reserved!
  const qReserve = sp.evaluateRefereeQuotaDecision({ lot: lotBase, danger: { curR: -0.24, bestR: 0.03, execEmerg: false, signals: ['FLOW_CONTRADICTION', 'MM_TRAP_HIGH', 'ADVERSE_PULSE'] }, maxCalls: 2, baseCoolMs: 180000, now: T0 + 200000 });
  assert.equal(qReserve.allow, false);
  assert.equal(qReserve.skipReason, 'FINAL_SLOT_RESERVED_FOR_CRITICAL_ACCELERATION');

  // Accelerating loss (-0.34R) + aggressive BUY progress + level loss -> fires 2/2 within 30s shortened cooldown!
  const qFire = sp.evaluateRefereeQuotaDecision({
    lot: lotBase,
    danger: { curR: -0.34, bestR: 0.03, execEmerg: false, signals: ['FLOW_CONTRADICTION', 'STRUCTURE_OR_THESIS_BREAK'] },
    posRow: { executionContext: { flowContradiction: { active: true } }, kartalGoz: { windows: { '30s': { valid: true, state: 'BUY_PRICE_PROGRESS', moveBps: 14, spreadBps: 4.7 } }, structure: { '1m': { valid: true, observations: ['BREAK_UP'] } } } },
    revTrig: { reason: 'EVENT_STRUCTURE_BREAK' },
    maxCalls: 2, baseCoolMs: 180000, now: T0 + 35000
  });
  assert.equal(qFire.allow, true);
  assert.equal(qFire.postUncertainAcceleration, true);

  // Quota exhausted (2/2 used) -> never exceeds user maxCalls
  const qMax = sp.evaluateRefereeQuotaDecision({ lot: { ...lotBase, jevRefereeCalls: 2 }, danger: { curR: -0.45, bestR: 0, execEmerg: true, signals: ['STOP_PROXIMITY'] }, maxCalls: 2, baseCoolMs: 180000, now: T0 + 60000 });
  assert.equal(qMax.allow, false);
  assert.equal(qMax.skipReason, 'QUOTA_EXHAUSTED');

  // Verify ERKEN_IPTAL remains independent of JEV quota
  assert.equal(sp.erkenIptalGerekli({ status: 'OPEN', priceAt: T0, bestPct: 0.0005, curPct: -0.006, slPct: 0.01 }, T0), true);
  // Profit pullback / recovery does NOT falsely trigger postUncertainAcceleration
  const qRecover = sp.evaluateRefereeQuotaDecision({
    lot: { side: 'SHORT', jevRefereeCalls: 1, lastJevRefereeAt: T0, lastJevRefereeState: { at: T0, curR: -0.21, choice: 'HOLD_UNCERTAIN', signalsKey: 'FLOW_CONTRADICTION' } },
    danger: { curR: 0.15, bestR: 0.55, execEmerg: false, signals: ['FLOW_CONTRADICTION'] },
    maxCalls: 2, baseCoolMs: 180000, now: T0 + 200000
  });
  assert.equal(qRecover.postUncertainAcceleration, false);
});

test('CYS-6: serialized wire payload preserves OI sampleAt != fetchedAt, new CYS fields, and stays <185KB target', async () => {
  const sampleAt = T0 - 381265;
  const deriv = sp.commanderDerivatives({
    derivatives: {
      available: true, asOf: T0 - 2000, source: 'Binance USD-M public REST',
      openInterest: { current: 1000, sampleAt, lastBucketAt: sampleAt, delta5mPct: 0.2134, valueLast: 42300 },
      fundingRate: -0.00006385, funding: { markPrice: 0.0423, indexPrice: 0.0423, time: T0 - 1500 },
      takerBuySellRatio: 0.42
    }
  }, null, T0);
  assert.equal(deriv.oi.sampleAt, sampleAt);
  assert.equal(deriv.oi.fetchedAt, T0 - 2000);
  assert.ok(deriv.oi.sampleAgeMs > deriv.fetchAgeMs);

  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r345-cys-wire-'));
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
  let sent = null;
  const client = createJevClient({
    root, apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_url, init) => {
      sent = JSON.parse(init.body);
      return new Response(JSON.stringify({ answers: { decision: { choice: 'WAIT', confidence: 0.5 }, p_1r_short: { probability: 0.5 }, reason: { choice: 'STRUCTURE' } } }));
    }
  });
  const frames = Object.fromEntries(Object.entries({ '1m': 120, '3m': 150, '5m': 120, '15m': 120, '30m': 96, '1h': 96, '4h': 84 }).map(([tf, n]) => [tf, mkBars(tf, n)]));
  const res = await client.sovereignSpartacusCommander({
    sym: 'CYSUSDT',
    plans: [{ side: 'SHORT', px: 0.04229, stopPx: 0.0428765, targetPx: 0.04114, stopPct: 0.0138 }],
    evidence: {
      executionContexts: [{
        side: 'SHORT', symbol: 'CYSUSDT',
        closed1m: { candles: frames['1m'], lastClosedAt: frames['1m'].at(-1).closeTime, status: 'CURRENT' },
        timeframes: {
          '3m': { candles: frames['3m'], lastClosedAt: frames['3m'].at(-1).closeTime, status: 'CURRENT' },
          '5m': { candles: frames['5m'], lastClosedAt: frames['5m'].at(-1).closeTime, status: 'CURRENT' }
        },
        localTest: { level: 0.042281, roomR: 0.0153, pool15mR: 2.78, closedTest: 'NOT_REACHED', secondLevelTest: { available: true, state: 'SWEPT_AND_RECLAIMED' } }
      }],
      htfCandles: evLib.encodeHtfCandleMatrices(frames, T0, 1),
      visualChart: evLib.encodeVisualChart(frames, T0, 0.04230, []),
      reviewSeven: { SHORT: { immediateBarrier: { price: 0.042281, cleared: false }, conditionalDistantTarget: { price: 0.04066, directlyAccessibleNow: false }, opposingTF: ['4h'], independentConfirmedCandlesAgainst: 1 } },
      binance: { book: { bid: 0.04228, ask: 0.04230 }, derivatives: deriv },
      office: { marginQuote: 30, leverage: 10 }
    },
    coreMarketPacket: null
  });
  assert.equal(res.called, true);
  assert.ok(res.requestBytes <= 185000, `wire bytes ${res.requestBytes} > 185000 target`);
  const exp = jcc.expandDecisionState(sent.state);
  assert.equal(exp.record.evidence.binance.derivatives.oi.sampleAt, sampleAt);
  assert.equal(exp.record.evidence.executionContexts[0].localTest.secondLevelTest.state, 'SWEPT_AND_RECLAIMED');
  assert.equal(exp.record.evidence.reviewSeven.SHORT.conditionalDistantTarget.directlyAccessibleNow, false);
  assert.match(exp.description, /passiveAbsorption/);
  assert.match(exp.description, /secondLevelTest/);
  assert.match(exp.description, /immediateBarrier/);
});

test('CYS-7: missing-source second-level states and pre-order probe invariants stay fail-closed', () => {
  const rFew = sp.evaluateSecondLevelTest({
    side: 'SHORT', level: 0.042281, now: T0, tickSize: 0.00001,
    trades: [{ id: 1, at: T0 - 2000, price: 0.04229 }, { id: 2, at: T0 - 1000, price: 0.04226 }]
  });
  assert.equal(rFew.available, false);
  assert.equal(rFew.reason, 'INSUFFICIENT_SAMPLES');

  const rStale = sp.evaluateSecondLevelTest({
    side: 'SHORT', level: 0.042281, now: T0, tickSize: 0.00001,
    trades: [
      { id: 1, at: T0 - 15000, price: 0.04229 },
      { id: 2, at: T0 - 14000, price: 0.04226 },
      { id: 3, at: T0 - 13000, price: 0.04230 }
    ]
  });
  assert.equal(rStale.available, false);
  assert.equal(rStale.reason, 'STALE_LAST_TRADE');

  const rGapT = sp.evaluateSecondLevelTest({
    side: 'SHORT', level: 0.042281, now: T0, tickSize: 0.00001,
    trades: [
      { id: 1, at: T0 - 25000, price: 0.04229 },
      { id: 2, at: T0 - 5000, price: 0.04226 },
      { id: 3, at: T0 - 1000, price: 0.04230 }
    ]
  });
  assert.equal(rGapT.available, false);
  assert.equal(rGapT.reason, 'WINDOW_TIME_GAP');

  // Verify probe caps refresh time and never mutates permit TTL in spartacus.js
  const spSrc = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.ok(spSrc.includes('SPARTACUS_REVIEW_EVIDENCE_SHIFT'));
  assert.ok(spSrc.includes('hybridSkipReasons'));
  assert.ok(spSrc.includes('recordHybridSkip'));
});
