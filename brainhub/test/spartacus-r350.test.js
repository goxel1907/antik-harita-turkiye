'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sp = require('../spartacus');
const { r350, createSpartacus, writeConfig, evaluateRefereeQuotaDecision } = sp;
const { StreamingMarket } = require('../market');
const { createKartalGoz } = require('../kartal-goz');
const { createJevClient } = require('../jev-decision');
const jcc = require('../jev-complete-context');
const { createBinanceLiveTransport } = require('../binance-live-transport');

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

test('R350-1: fast two-sided severe backup stop rejects single wick and spread blowout, fires on 3 distinct ticks, protects remaining qty without duplicate orders', async () => {
  const nowBase = 1800000000000;
  for (const side of ['SHORT', 'LONG']) {
    const L = side === 'LONG';
    const stopPx = L ? 0.02482 : 0.02482;
    const entryPx = L ? 0.02524 : 0.02440;
    const lot = { id: 'fast_' + side, sym: 'JELLYJELLYUSDT', side, status: 'OPEN', openedAt: nowBase - 10000, stopPx, slPct: 0.0172, spreadBps: 4 };
    const rt = {};

    const quote = (t, uid, bid, ask) => r350.fastBreachCheck({ lot, rt, bid, ask, exchangeAt: t, receivedAt: t, updateId: uid, nowMs: t });
    // Single-side spread blowout must NOT trigger
    assert.equal(quote(nowBase, 1, L ? 0.02420 : 0.02470, L ? 0.02500 : 0.02560).triggered, false);
    // 1 or 2 ticks or <120ms span must NOT trigger
    const b1 = L ? 0.02450 : 0.02530, a1 = L ? 0.02451 : 0.02531;
    assert.equal(quote(nowBase + 100, 2, b1, a1).triggered, false);
    assert.equal(quote(nowBase + 150, 3, b1, a1).triggered, false);
    // Duplicate updateId must NOT advance count
    assert.equal(quote(nowBase + 250, 3, b1, a1).triggered, false);
    // 3rd distinct event >=120ms span fires two-sided severe breach
    const fired = quote(nowBase + 260, 4, b1, a1);
    assert.equal(fired.triggered, true);
    assert.equal(fired.mode, 'FAST_SEVERE_TWO_SIDED_BREACH');
    assert.equal(fired.count, 3);
  }

  // Verify live WS push hook -> immediate closeLot with exact remaining qty, reduceOnly, stop cancel, zero duplicate orders
  let now = nowBase;
  const root = mkTmp('r350-fast-stop-');
  writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: false });
  const orderCalls = [], cancelCalls = [];
  const stream = new StreamingMarket({ WebSocketImpl: null, now: () => now });
  stream.ensureSymbol('JELLYJELLYUSDT');
  const spInst = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, armed: () => true, testMode: () => true,
    streamSnapshotOf: s => stream.snapshot(s, now),
    syncWatchedPositions: syms => stream.setWatchedPositions(syms, ev => spInst.onPositionStreamEvent(ev)),
    transport: {
      async _fetchJson(method, ep, { params = {} } = {}) {
        if (ep === '/fapi/v1/order') {
          orderCalls.push({ method, params });
          return { orderId: 55501, symbol: params.symbol, status: 'FILLED', executedQty: params.quantity, avgPrice: '0.02547', updateTime: now };
        }
        if (ep === '/fapi/v1/userTrades') {
          return [{ id: 901, orderId: 55501, time: now, side: 'BUY', qty: '17220', price: '0.02547', realizedPnl: '-18.4', commission: '0.22' }];
        }
        return [];
      },
      async placeRunnerStop() { return { ok: true, algoId: 888 }; },
      async cancelAlgoOrder(args) { cancelCalls.push(args.algoId); return { ok: true }; }
    }
  });
  const lot = {
    id: 'spjelly350', sym: 'JELLYJELLYUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', mode: 'TEST',
    qty: 17220, origQty: 34440, partialDone: true, entryPrice: 0.02440, curPx: 0.02440, stopPx: 0.02482, initialStopPx: 0.02482,
    slPct: 0.0172, marginQuote: 70, leverage: 12, status: 'OPEN', openedAt: now - 15000, stopAlgoId: 888, tickSize: 0.00001, lotStep: 1, hedge: false, spreadBps: 4
  };
  spInst._test.lots.set(lot.id, lot);
  stream.setWatchedPositions(['JELLYJELLYUSDT'], ev => spInst.onPositionStreamEvent(ev));

  // Unrelated symbol ignored
  stream.ensureSymbol('OTHERUSDT');
  stream.ingest({ e: 'bookTicker', s: 'OTHERUSDT', E: now, u: 1, b: '100', a: '100.01', B: '10', A: '10' });
  assert.equal(lot.stopTriggerAudit350, undefined);

  // Real mark + last trade touch + 3 fast two-sided jumps
  stream.ingest({ e: 'markPriceUpdate', s: 'JELLYJELLYUSDT', E: now, p: '0.02475' });
  stream.ingest({ e: 'aggTrade', s: 'JELLYJELLYUSDT', E: now, T: now, a: 1, p: '0.02485', q: '500', m: false });
  stream.ingest({ e: 'bookTicker', s: 'JELLYJELLYUSDT', E: now, u: 10, b: '0.02546', a: '0.02548', B: '100', A: '100' });
  now += 90;
  stream.ingest({ e: 'bookTicker', s: 'JELLYJELLYUSDT', E: now, u: 11, b: '0.02547', a: '0.02549', B: '100', A: '100' });
  now += 90;
  stream.ingest({ e: 'bookTicker', s: 'JELLYJELLYUSDT', E: now, u: 12, b: '0.02548', a: '0.02550', B: '100', A: '100' });
  // Extra 4th tick racing immediately must NOT send a duplicate order
  now += 50;
  stream.ingest({ e: 'bookTicker', s: 'JELLYJELLYUSDT', E: now, u: 13, b: '0.02549', a: '0.02551', B: '100', A: '100' });
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));

  assert.equal(orderCalls.length, 1, 'must submit exactly one backup close order');
  assert.equal(orderCalls[0].params.quantity, '17220', 'must close exact remaining post-partial qty');
  assert.equal(orderCalls[0].params.reduceOnly, 'true', 'must be reduceOnly');
  assert.ok(cancelCalls.includes(888), 'must cancel exchange algo stop');
  assert.equal(spInst.status().telemetry.fastStopShields350, 1);
  assert.equal(lot.stopTriggerAudit350.milestones.firstLastTradeTouch.markPx, 0.02475);
  assert.ok(lot.stopTriggerAudit350.milestones.firstLastTradeTouch.markLagBps > 0);
  assert.ok(lot.stopTriggerAudit350.fastPathTriggered);
  stream.shutdown();

  // Verify exchange STOP_MARKET still mandates MARK_PRICE & priceProtect=true
  const btSrc = fs.readFileSync(path.join(__dirname, '..', 'binance-live-transport.js'), 'utf8');
  assert.match(btSrc, /workingType:'MARK_PRICE'[\s\S]{0,80}priceProtect:'true'/);
});

test('R350-2: counter-book depth and 171ms jump stress reach JEV wire packets with immutable user margin', async () => {
  const now = 1800000010000;
  const bookLevels = {
    at: now - 50, source: 'LOCAL_L2_DIFF_BOOK',
    bids: [[0.02438, 10000]],
    asks: [[0.02440, 8000], [0.02455, 10000], [0.02480, 10000]]
  };
  const recentTrades30s = [
    { at: now - 500, price: 0.02482, qty: 2000, quote: 49.64 },
    { at: now - 329, price: 0.02547, qty: 5000, quote: 127.35 }
  ];
  const stressShort = r350.stopStress({ side: 'SHORT', entryPx: 0.02440, stopPx: 0.02482, notionalUsd: 840, bookLevels, recentTrades30s, spreadBps: 8, now });
  assert.equal(stressShort.stressLevel, 'EXTREME');
  assert.equal(stressShort.marginImmutable, true);
  assert.ok(stressShort.vwapSweepSlippageBps > 50);
  assert.ok(stressShort.maxAdverseJump200msBps > 200);
  assert.ok(stressShort.unfilledNotionalUsd > 0);
  assert.ok(stressShort.estimatedStopSlippageR > 0);

  // Missing depth must report null, never fake 0
  const miss = r350.stopStress({ side: 'LONG', entryPx: 100, stopPx: 98, notionalUsd: 400, now });
  assert.equal(miss.stressLevel, 'UNKNOWN');
  assert.equal(miss.vwapSweepSlippageBps, null);

  // Wire verification in commander & manage
  const root = mkTmp('r350-wire-');
  fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
  const captured = [];
  const client = createJevClient({
    root, clock: () => now, apiKey: 'sk-or-v1-' + 'a'.repeat(40),
    fetchImpl: async (_url, init) => {
      assert.ok(Buffer.byteLength(init.body, 'utf8') <= 192000);
      captured.push(jcc.expandDecisionState(JSON.parse(init.body).state));
      return new Response(JSON.stringify({ answers: { decision: { choice: 'WAIT', confidence: 0.5 }, pos_1: { choice: 'HOLD_UNCERTAIN', confidence: 0.4 } } }));
    }
  });
  const rev350 = r350.buildReview350({ plans: [{ side: 'SHORT', px: 0.02440, stopPx: 0.02482, safeLev: 12 }], policy: { marginQuote: 70, leverage: 12 }, liveBook: { bid: 0.02438, ask: 0.02440, bq: 10000, aq: 8000 }, streamSnap: { _orderBookLevels: bookLevels, _recentTrades30s: recentTrades30s }, spreadBps: 8, now });
  assert.equal(rev350.stopExecutionStress.SHORT.notionalUsd, 840);
  await client.sovereignSpartacusCommander({ sym: 'JELLYJELLYUSDT', plans: [{ side: 'SHORT', px: 0.02440, stopPx: 0.02482 }], evidence: { review350: rev350 } });
  assert.equal(captured[0].record.evidence.review350.stopExecutionStress.SHORT.stressLevel, 'EXTREME');
  assert.match(captured[0].description, /review350/);

  await client.sovereignSpartacusManage({ openPositions: [{ id: 'p1', sym: 'JELLYJELLYUSDT', side: 'SHORT', priceFresh: true, curPx: 0.02440, pnlR: 0, quoteEvidence: { last: { bid: 0.02438, ask: 0.02440, exchangeAt: now - 50, receivedAt: now - 20 } }, stopExecutionStress: stressShort }] });
  assert.equal(captured[1].record.openPositions[0].stopExecutionStress.stressLevel, 'EXTREME');
  await client.sovereignSpartacusManage({ openPositions: [{ id: 'p1', sym: 'JELLYJELLYUSDT', side: 'SHORT', priceFresh: false, curPx: 0.02440, pnlR: 0, stopExecutionStress: stressShort }] });
  assert.equal(captured[2].record.openPositions[0].stopExecutionStress, null);
});

test('R350-3: two-way passive absorption / adverse price move feeds advisory trap symmetrically without vetoing', () => {
  const now = 1800000020000;
  const mk = (sideBuy, buyQ, sellQ, moveBps, refill) => ({
    symbol: 'JELLYJELLYUSDT', now,
    stream: {
      symbol: 'JELLYJELLYUSDT', available: true, asOf: now - 200, bookAsOf: now - 200, cvdAsOf: now - 400, spreadBps: 4,
      localL2: { available: true, sequenceHealthy: true, ageMs: 150, replenishment: { side: refill } },
      orderFlow: {
        windows: {
          '30s': { buyRatio: sideBuy, buyQuote: buyQ * 0.4, sellQuote: sellQ * 0.4, trades: 25, coverageMs: 29000, priceMoveBps: moveBps },
          '120s': { buyRatio: sideBuy, buyQuote: buyQ, sellQuote: sellQ, trades: 80, coverageMs: 118000, priceMoveBps: moveBps }
        }
      }
    }
  });
  // JELLYJELLY: $21,381.59 sell vs $9,192.75 buy while price rose +28 bps
  const shortObs = createKartalGoz()(mk(9192.75 / (9192.75 + 21381.59), 9192.75, 21381.59, 28, 'BID'));
  assert.equal(shortObs.passiveAbsorption.horizonComparison.regime, 'AGGRESSIVE_SELL_ABSORBED_PRICE_UP');
  assert.equal(shortObs.passiveAbsorption.advisoryTrap.SHORT.active, true);
  assert.equal(shortObs.passiveAbsorption.advisoryTrap.SHORT.l2BidReplenished, true);
  assert.equal(shortObs.passiveAbsorption.advisoryTrap.advisoryOnly, true);
  assert.equal(shortObs.passiveAbsorption.advisoryTrap.canVeto, false);
  const mmShort = sp.computeMmTrapAndConsensus({ side: 'SHORT', form1m: null, micro: null, kartalGoz: shortObs, higherTrends: null, formations: [], b30: null, b120: null, windowConflict: false });
  assert.ok(mmShort.mmTrapRisk.signals.includes('ADVERSE_PASSIVE_ABSORPTION_TRAP'));
  assert.ok(mmShort.flowContradiction.reasons.includes('KARTAL_120S_SELL_PRESSURE_PRICE_UP'));
  assert.equal(mmShort.mmTrapRisk.canVeto, false);

  // Symmetric LONG mirror
  const longObs = createKartalGoz()(mk(0.70, 21000, 9000, -25, 'ASK'));
  assert.equal(longObs.passiveAbsorption.horizonComparison.regime, 'AGGRESSIVE_BUY_ABSORBED_PRICE_DOWN');
  assert.equal(longObs.passiveAbsorption.advisoryTrap.LONG.active, true);
  assert.equal(longObs.passiveAbsorption.advisoryTrap.LONG.l2AskReplenished, true);
});

test('R350-4: unified 3000ms / trades>=5 freshness contract removes false buyRatio and unconfirmed committee/spot', () => {
  const now = 1800000030000;
  const staleTradeAt = now - 3347; // Exact JELLYJELLY age!
  const kg = createKartalGoz()({
    symbol: 'JELLYJELLYUSDT', now,
    stream: {
      symbol: 'JELLYJELLYUSDT', available: true, asOf: now - 100, bookAsOf: now - 100, cvdAsOf: staleTradeAt, spreadBps: 4,
      orderFlow: { windows: { '30s': { buyRatio: 0.25, buyQuote: 1000, sellQuote: 3000, trades: 20, coverageMs: 28000, priceMoveBps: -5 }, '120s': { buyRatio: 0.30, buyQuote: 9192, sellQuote: 21381, trades: 60, coverageMs: 118000, priceMoveBps: 28 } } }
    }
  });
  assert.equal(kg.windows['30s'].valid, false);
  assert.equal(kg.windows['120s'].valid, false);
  assert.equal(kg.windows['120s'].buyRatio, null);
  assert.equal(kg.windows['120s'].rawBuyRatio, 0.30);
  assert.equal(kg.passiveAbsorption.windows['120s'].reliable, false);

  const norm = sp.normalizeCommanderTakerFlow({
    available: true, symbol: 'JELLYJELLYUSDT', asOf: now - 100, fetchedAt: now - 100, lastTradeAt: staleTradeAt,
    windows: { '30s': { trades: 20, coverageMs: 28000, buyPct: 25 }, '120s': { trades: 60, coverageMs: 118000, buyPct: 30 } }
  }, 'JELLYJELLYUSDT', now, true);
  assert.equal(norm.windows['120s'].valid, false);
  assert.equal(norm.windows['120s'].buyRatio, null);

  const prov = sp.buildSourceProvenanceManifest({
    stage: 'DECISION', at: now, kartalGoz: kg,
    takerFlow: norm,
    mm: { state: 'OBSERVED', spot: { state: 'UNAVAILABLE', reason: 'NO_SPOT_PAIR' } },
    committeeSent: null, committeeStatus: 'QUICK_COOLING'
  });
  assert.equal(prov.kartalFlow120s.reliable, false);
  assert.equal(prov.kartalFlow120s.buyRatio, null);
  assert.equal(prov.kartalFlow120s.countsAsConfirmation, false);
  assert.equal(prov.takerFlow30s.reliable, false);
  assert.equal(prov.takerFlow30s.buyRatio, null);
  assert.equal(prov.committee.countsAsSupport, false);
  assert.equal(prov.spot.countsAsSupport, false);

  const mhf = sp.buildManageMultiHorizonFlow({ side: 'SHORT', kartalGoz: kg, now });
  assert.equal(mhf.live120s.reliable, false);
  assert.equal(mhf.live120s.buyRatio, null);
  assert.equal(mhf.live120s.countsAsConfirmation, false);

  const rev = r350.buildReview350({ sourceProvenance: prov, kartalGoz: kg, now });
  assert.equal(rev.confirmationAudit.flow30sConfirmed, false);
  assert.equal(rev.confirmationAudit.flow120sConfirmed, false);
  assert.equal(rev.confirmationAudit.committeeConfirmed, false);
  assert.equal(rev.confirmationAudit.spotConfirmed, false);
});

test('R350-5: post-quota verified new danger allows exactly one emergency JEV call sharing max=1 ceiling with R347', () => {
  const now = 1800000040000;
  const w30 = { valid: true, trades: 25, coverageMs: 29000, moveBps: 9, spreadBps: 2, buyRatio: 0.78, state: 'BUY_PRICE_PROGRESS', sourceAt: now - 300 };
  const baseLot = {
    side: 'SHORT', jevRefereeCalls: 2, lastJevRefereeAt: now - 60000,
    jevManageLog: [
      { actor: 'JEV_MODEL', action: 'HOLD', decision: { choice: 'HOLD_UNCERTAIN' } },
      { actor: 'JEV_MODEL', action: 'HOLD', decision: { choice: 'HOLD_THESIS' } }
    ],
    lastJevRefereeState: { at: now - 60000, curR: -0.10, choice: 'HOLD_THESIS', signalsKey: 'MM_TRAP_HIGH' }
  };
  const posRow = { thesisGuard: { thesisBroken: true }, kartalGoz: { windows: { '30s': w30 } }, stopExecutionStress: { stressLevel: 'EXTREME' } };
  const danger = { curR: -0.38, bestR: 0.12, severeLocalDanger: true, signals: ['MM_TRAP_HIGH', 'FLOW_CONTRADICTION', 'STRUCTURE_OR_THESIS_BREAK'] };

  const allowed = evaluateRefereeQuotaDecision({ lot: baseLot, danger, posRow, maxCalls: 2, now, confirmedAlarm: false, severeLocalWithoutCommittee: true });
  assert.equal(allowed.allow, true);
  assert.equal(allowed.postQuotaDanger350, true);
  assert.equal(allowed.cooldownRule, 'VERIFIED_POST_QUOTA_NEW_DANGER');

  // Once consumed (either by R347 or R350), ANY further post-quota call is strictly blocked
  assert.equal(evaluateRefereeQuotaDecision({ lot: { ...baseLot, postQuotaExtraUsed350: true }, danger, posRow, maxCalls: 2, now, confirmedAlarm: true }).allow, false);
  assert.equal(evaluateRefereeQuotaDecision({ lot: { ...baseLot, jevRefereeCalls: 3 }, danger, posRow, maxCalls: 2, now, confirmedAlarm: true }).allow, false);
  // Missing fresh adverse flow or insufficient deterioration stays blocked
  assert.equal(evaluateRefereeQuotaDecision({ lot: baseLot, danger: { ...danger, curR: -0.20 }, posRow, maxCalls: 2, now, confirmedAlarm: true }).allow, false);
  assert.equal(evaluateRefereeQuotaDecision({ lot: baseLot, danger, posRow: { ...posRow, kartalGoz: { windows: { '30s': { ...w30, sourceAt: now - 4000 } } } }, maxCalls: 2, now, confirmedAlarm: true }).allow, false);
});

test('R350-6: stopTriggerAudit350 records honest missing reasons when mark price or exchange triggerTime is absent', () => {
  const lot = { id: 'a1', sym: 'XUSDT', side: 'SHORT', qty: 100, stopPx: 1.05, stopAlgoId: 42, hedge: false };
  r350.recordStopAuditEvent(lot, 'stopAlgoParams', { algoId: 42, clientAlgoId: 'SPSa1', triggerPrice: 1.05, quantity: 100, now: 1000 });
  r350.recordStopAuditEvent(lot, 'firstExecutableBookTouch', { now: 2000, exchangeAt: 1990, receivedAt: 2000, bid: 1.049, ask: 1.051 });
  assert.equal(lot.stopTriggerAudit350.milestones.firstExecutableBookTouch.markPx, null);
  assert.equal(lot.stopTriggerAudit350.milestones.firstExecutableBookTouch.markMissingReason, 'MARK_PRICE_UNAVAILABLE');
  assert.equal(lot.stopTriggerAudit350.milestones.firstExecutableBookTouch.depthMissingReason, 'COUNTER_DEPTH_UNAVAILABLE');
  const fin = r350.finalizeStopAudit(lot, { why: 'STOP', exitEvidence: { algoId: 42, triggerAt: null }, exitTiming: { firstExitFillAt: 4200, lastExitFillAt: 4200 }, exitFills: [{ qty: 100, price: 1.06 }] });
  assert.equal(fin.orderTrace.exchangeAlgoTriggerAt, null);
  assert.equal(fin.orderTrace.exchangeAlgoTriggerMissingReason, 'EXCHANGE_ALGO_TRIGGER_TIME_UNAVAILABLE');
  assert.equal(fin.orderTrace.touchToFirstFillMs, 2210);
  assert.equal(fin.orderTrace.reduceOnly, true);
  assert.equal(fin.stopAlgoParams.workingType, 'MARK_PRICE');
  assert.equal(fin.stopAlgoParams.priceProtect, true);
});
