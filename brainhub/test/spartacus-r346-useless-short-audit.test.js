'use strict';
// R2544.346 Ek Görev — USELESSUSDT SHORT (sp9927a837ec46) doğrulama paketi:
// U1: Çok kaynaklı kotasyon (WS_BOOK / WS_DEPTH20 / WS_LOCAL_L2 / REST_SYMBOL / REST_DEPTH5),
//     sembol bazlı REST birleştirme, 429/timeout/kesinti/iyileşme, samePriceNewTimeAccepted,
//     sıra dışı eski kotasyonun taze akışı ezmemesi ve arena alreadySeenSkips.
// U2: JEV son serileştirilmiş kanıtında Kartal sourceAt/ageMs, spot availabilityClass,
//     funding kurtarma/null, kurul 0 oy, 30s vs 120s kesim ayrımı, postResponseRecheck,
//     HOLD_UNCERTAIN vs SYSTEM_AUTO_PARTIAL/KAR_MERDIVENI öğrenim ayrımı ve <=185KB / <192KB bütçe.
// U3: 17x plan / 13x yürütülen leverageAudit (LIVE ack vs TEST simulation), entryReasonTr ve
//     TOP3_ARENA vs Kartal ADAY #7 selectionProvenance ayrımı.
// U4: Kısmi kâr sonrası bayat markPrice engelinin daraltılması (<=3500ms), stop miktar senkronu
//     (önce yeni stop sonra eski iptal), stop temasında hızlı positionRisk yoklaması,
//     8280ms algılama/kayıt ayrımı ve kapanış sonrası çift emir/öğrenim engeli.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const spLib = require('../spartacus');
const { LocalL2Manager } = require('../local-l2');
const { createKartalGoz } = require('../kartal-goz');
const { createJevClient } = require('../jev-decision');
const { expandCompleteRequest } = require('../jev-complete-context');

const BASE_T = Date.parse('2026-12-20T21:55:00.000Z'); // 21.12.2026 00:55:00 TSİ

function makeRoot(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeFakeTransport(state) {
  return {
    async _fetchJson(method, endpoint, { params = {} } = {}) {
      if (endpoint.endsWith('exchangeInfo')) {
        return {
          symbols: [{
            symbol: params.symbol || state.sym || 'USELESSUSDT',
            filters: [
              { filterType: 'LOT_SIZE', stepSize: '1', minQty: '1' },
              { filterType: 'PRICE_FILTER', tickSize: '0.00001' },
              { filterType: 'MIN_NOTIONAL', notional: '5' }
            ]
          }]
        };
      }
      if (endpoint.endsWith('leverageBracket')) {
        return [{ symbol: params.symbol, brackets: [{ notionalCap: 50000, initialLeverage: state.brMax ?? 25 }] }];
      }
      if (endpoint.endsWith('dual')) return { dualSidePosition: false };
      if (endpoint.endsWith('leverage')) {
        const lev = Number(params.leverage);
        state.levCalls.push(lev);
        return { symbol: params.symbol, leverage: state.forceAckLev ?? lev };
      }
      if (endpoint.endsWith('/order') && method === 'POST') {
        state.orders.push(params);
        const qty = Number(params.quantity);
        if (params.newClientOrderId?.startsWith('SPP')) {
          state.posAmt = (state.posAmt || 0) + (params.side === 'BUY' ? qty : -qty);
          return { orderId: 2820779194, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: String(qty), avgPrice: state.partialAvg || '0.13026', updateTime: state.now };
        }
        if (params.newClientOrderId?.startsWith('SPX')) {
          state.posAmt = 0;
          return { orderId: 2820888000, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: String(qty), avgPrice: state.closeAvg || '0.13104', updateTime: state.now };
        }
        state.posAmt = params.side === 'SELL' ? -qty : qty;
        return { orderId: 2820724948, clientOrderId: params.newClientOrderId, status: 'FILLED', executedQty: String(qty), avgPrice: state.entryAvg || '0.13203456', updateTime: state.entryFillAt ?? state.now };
      }
      if (endpoint.endsWith('positionRisk')) {
        state.posRiskCalls = (state.posRiskCalls || 0) + 1;
        if (state.posAmt === 0) return [];
        return [{
          symbol: state.sym || 'USELESSUSDT',
          positionSide: 'BOTH',
          positionAmt: String(state.posAmt),
          markPrice: String(state.markPrice ?? 0.1319),
          liquidationPrice: String(state.liqPrice ?? 0.141)
        }];
      }
      if (endpoint.endsWith('userTrades')) {
        return state.trades || [];
      }
      if (endpoint.endsWith('algoOrder') && method === 'GET') {
        return state.algoStatus || { algoId: 1001, algoStatus: 'OPEN', symbol: state.sym || 'USELESSUSDT' };
      }
      return [];
    },
    async placeRunnerStop(args) {
      state.stopCalls.push(args);
      if (state.failNextStop) {
        state.failNextStop = false;
        return { ok: false, reason: state.failStopReason || 'STOP_REJECTED', exchangeError: state.failStopCode ? { code: state.failStopCode } : undefined };
      }
      const algoId = 1000 + state.stopCalls.length;
      return { ok: true, algoId };
    },
    async cancelAlgoOrder(args) {
      state.cancelCalls.push(args);
      return { ok: true };
    }
  };
}

test('U1: LocalL2 topQuote, multi-source priority, samePriceNewTimeAccepted, coalesced REST, 429/timeout/recovery', async () => {
  // 1) LocalL2Manager emits healthy topQuote with real exchange/receive timestamps
  let t = BASE_T;
  const l2 = new LocalL2Manager({
    now: () => t,
    snapshotLoader: async () => ({ lastUpdateId: 100, bids: [['0.13195', '1000']], asks: [['0.13198', '1000']] })
  });
  l2.ensureSymbol('USELESSUSDT', { priority: 'POSITION' });
  await l2._seed('USELESSUSDT');
  l2.ingest({ e: 'depthUpdate', s: 'USELESSUSDT', E: t - 50, U: 99, u: 101, pu: 98, b: [['0.13196', '1500']], a: [['0.13198', '0'], ['0.13199', '1200']] });
  const l2Snap = l2.snapshot('USELESSUSDT', t);
  assert.equal(l2Snap.available, true);
  assert.equal(l2Snap.topQuote.source, 'WS_LOCAL_L2');
  assert.equal(l2Snap.topQuote.bid, 0.13196);
  assert.equal(l2Snap.topQuote.ask, 0.13199);
  assert.equal(l2Snap.topQuote.exchangeAt, t - 50);
  assert.equal(l2Snap.topQuote.updateId, 101);

  // 2) Full refreshQuote / onPrice / recovery lifecycle
  const root = makeRoot('sp-u1-');
  spLib.writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: true, jevManageMode: 'REFEREE', marginQuote: 30, leverage: 13 });
  let streamSnap = {
    symbol: 'USELESSUSDT', available: true, asOf: t,
    bid: 0.13190, ask: 0.13195, bookAsOf: t - 500, bookReceivedAt: t - 450, bookUpdateId: 10,
    depthAsOf: t - 300, depthQuote: { source: 'WS_DEPTH20', at: t - 300, bid: 0.13191, ask: 0.13196, receivedAt: t - 260, updateId: 20 },
    localL2: l2Snap
  };
  let restMode = 'OK', restCalls = 0, manageCalls = 0;
  const trState = { now: t, sym: 'USELESSUSDT', levCalls: [], orders: [], stopCalls: [], cancelCalls: [], posAmt: -2954 };
  const sp = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => t, autoTimers: false,
    testMode: () => true, armed: () => true, balance: () => ({ ok: true, available: 500 }),
    credentials: () => ({ apiKey: 'TEST', apiSecret: 'TEST' }),
    streamSnapshotOf: () => streamSnap,
    fetchBook: async (sym) => {
      restCalls++;
      if (restMode === '429') return { ok: false, symbol: sym, errorReason: 'RATE_LIMIT_429', httpStatus: 429 };
      if (restMode === 'TIMEOUT') { const e = new Error('timeout'); e.name = 'TimeoutError'; throw e; }
      if (restMode === 'EMPTY') return null;
      return { symbol: sym, bid: 0.13197, ask: 0.13200, exchangeAt: t - 40, receivedAt: t - 20, updateId: 104, source: 'REST_DEPTH5' };
    },
    jevManage: async () => { manageCalls++; return { ok: true, called: true, posActions: [] }; },
    transport: makeFakeTransport(trState)
  });

  // Open SHORT lot manually
  const l = {
    id: 'sp_u1_short', status: 'OPEN', mode: 'TEST', sym: 'USELESSUSDT', side: 'SHORT',
    setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    entryPrice: 0.13203456, stopPx: 0.13362, initialStopPx: 0.13362, slPct: 0.012,
    qty: 2954, origQty: 2954, stopAlgoId: 1001, openedAt: t - 10000,
    leverage: 13, marginQuote: 30, stopPhase: 'KORUMA', stopMoves: 0
  };
  sp._test.lots.set(l.id, l);

  // refreshQuote picks newest timestamp across WS_BOOK (t-500), WS_DEPTH20 (t-300), WS_LOCAL_L2 (t-50)
  await sp._test.refreshQuote(l);
  assert.equal(l.quoteEvidence.last.source, 'WS_LOCAL_L2');
  assert.equal(l.quoteEvidence.last.exchangeAt, t - 50);

  // Out-of-order older quote must NOT overwrite fresher state
  sp.onPrice('USELESSUSDT', 0.13000, 0.13001, t, { symbol: 'USELESSUSDT', exchangeAt: t - 200, receivedAt: t - 10, updateId: 90, source: 'WS_BOOK' });
  assert.equal(l.quoteEvidence.last.exchangeAt, t - 50);
  assert.equal(l.quoteDiagnostics.rejectDetail.OUT_OF_ORDER, 1);

  // Same bid/ask with NEWER verified exchangeAt + updateId IS accepted (not falsely rejected as repeat)
  t += 100;
  sp.onPrice('USELESSUSDT', 0.13196, 0.13199, t, { symbol: 'USELESSUSDT', exchangeAt: t - 30, receivedAt: t - 10, updateId: 103, source: 'WS_LOCAL_L2' });
  assert.equal(l.quoteEvidence.samePriceNewTimeAccepted, 1);
  assert.equal(l.quoteEvidence.samples, 2);

  // Identical (exchangeAt, updateId) pushed via top3ArenaTick is skipped cleanly (no fake INVALID_OR_REPEAT)
  streamSnap = { symbol: 'USELESSUSDT', bid: 0.13196, ask: 0.13199, bookAsOf: t - 30, bookReceivedAt: t - 10, bookUpdateId: 103 };
  await sp.top3ArenaTick();
  assert.equal(l.quoteDiagnostics.alreadySeenSkips, 1);
  assert.equal(l.quoteDiagnostics.rejectDetail.REPEAT_SAME_EVENT || 0, 0);

  // Disconnect all WS sources + REST 429 + Timeout -> STALE_OR_MISSING_POSITION_QUOTE, exchange stop stays intact
  t += 5000;
  streamSnap = { symbol: 'USELESSUSDT', available: false, bid: 0.13196, ask: 0.13199, bookAsOf: t - 5030, bookReceivedAt: t - 5010, bookUpdateId: 103 };
  restMode = '429';
  // Two concurrent refreshQuote calls on SAME symbol must coalesce into ONE REST call
  await Promise.all([sp._test.refreshQuote(l), sp._test.refreshQuote(l)]);
  assert.equal(restCalls, 1, 'concurrent REST calls on same symbol must coalesce');
  assert.equal(l.quoteDiagnostics.errorsByReason.RATE_LIMIT_429, 1);
  assert.equal(l.stopAlgoId, 1001, 'exchange protective stop stays intact during disconnect');

  // manageTick marks awaitingFreshQuoteRecovery and preserves stop
  await sp.manageTick();
  assert.equal(Boolean(l.awaitingFreshQuoteRecovery), true);
  assert.equal(l.awaitingFreshQuoteRecovery.exchangeStopProtected, true);
  assert.equal(l.stopAlgoId, 1001);
  assert.equal(l.hybridSkipLog.at(-1).reason, 'STALE_OR_MISSING_POSITION_QUOTE');

  // Timeout error recorded distinctly
  t += 2000;
  restMode = 'TIMEOUT';
  await sp._test.refreshQuote(l);
  assert.equal(l.quoteDiagnostics.errorsByReason.BOOK_TIMEOUT, 1);

  // Fresh REST_DEPTH5 arrives -> clears awaitingFreshQuoteRecovery and records recovery gap
  t += 2000;
  restMode = 'OK';
  await sp._test.refreshQuote(l);
  assert.equal(l.awaitingFreshQuoteRecovery, undefined);
  assert.equal(l.quoteDiagnostics.recoveries, 1);
  assert.ok(l.quoteDiagnostics.lastRecoveryGapMs >= 4000);
  assert.equal(l.quoteEvidence.last.source, 'REST_DEPTH5');
});

test('U2: Kartal sourceAt/ageMs, spot availabilityClass, funding recovery, HOLD_UNCERTAIN vs auto-partial attribution, wire size', async () => {
  const now = Date.parse('2026-12-20T21:58:40.444Z');
  const kg = createKartalGoz()({
    symbol: 'USELESSUSDT', now, rank: 7, tier: 'ADAY',
    stream: {
      symbol: 'USELESSUSDT', available: true, asOf: now - 120,
      bookAsOf: now - 150, cvdAsOf: now - 200, spreadBps: 2.3,
      orderFlow: {
        windows: {
          '30s': { buyRatio: 0.6266, priceMoveBps: 5, trades: 47, coverageMs: 29000, buyQuote: 4000, sellQuote: 2400 },
          '120s': { buyRatio: 0.6459, priceMoveBps: 22.02, trades: 180, coverageMs: 118000, buyQuote: 12000, sellQuote: 6600 }
        }
      },
      localL2: {
        available: false, state: 'COLD', sequenceHealthy: false, lastEventAt: null
      }
    },
    tickSize: 0.00001
  });
  assert.equal(kg.flowAsOf, now - 200);
  assert.equal(kg.flowAgeMs, 200);
  assert.equal(kg.bookAsOf, now - 150);
  assert.equal(kg.bookAgeMs, 150);
  assert.equal(kg.windows['30s'].sourceAt, now - 200);
  assert.equal(kg.windows['30s'].ageMs, 200);
  assert.equal(kg.windows['30s'].quoteAgeMs, 150);

  // Spot availability classes: PAIR_NOT_LISTED, TIME_SKEW_OR_PAIRING_MISMATCH, TRANSIENT_FEED_OR_WARMUP; null stays null
  const provNoPair = spLib.buildSourceProvenanceManifest({
    stage: 'DECISION', at: now, kartalGoz: kg,
    mm: { state: 'OBSERVED', spot: { state: 'UNAVAILABLE', reason: 'NO_SPOT_PAIR', ageMs: 0, skewMs: 0 } },
    deriv: { available: true, asOf: now - 500, funding: { ratePct: null } },
    committeeSent: null, committeeStatus: 'NO_VALID_VOTE'
  });
  assert.equal(provNoPair.spot.availabilityClass, 'PAIR_NOT_LISTED');
  assert.equal(provNoPair.spot.ageMs, null, 'UNAVAILABLE spot ageMs must be null, never 0');
  assert.equal(provNoPair.spot.skewMs, null, 'UNAVAILABLE spot skewMs must be null, never 0');
  assert.equal(provNoPair.spot.countsAsSupport, false);
  assert.equal(provNoPair.committee.voters, 0);
  assert.equal(provNoPair.committee.countsAsSupport, false);
  assert.equal(provNoPair.committee.neutralSupport, false);
  assert.equal(provNoPair.funding.reliable, false);
  assert.equal(provNoPair.funding.missingReason, 'FUNDING_RATE_UNAVAILABLE');
  assert.equal(provNoPair.l2Depth.ageMs, 150);

  const provSkew = spLib.buildSourceProvenanceManifest({
    stage: 'DECISION', at: now, mm: { state: 'OBSERVED', spot: { state: 'UNAVAILABLE', reason: 'MISSING_OR_SKEWED_PAIR' } }
  });
  assert.equal(provSkew.spot.availabilityClass, 'TIME_SKEW_OR_PAIRING_MISMATCH');
  const provWarm = spLib.buildSourceProvenanceManifest({
    stage: 'DECISION', at: now, mm: { state: 'UNAVAILABLE', spot: { state: 'UNAVAILABLE', reason: 'NO_SPOT_REFERENCE' } }
  });
  assert.equal(provWarm.spot.availabilityClass, 'TRANSIENT_FEED_OR_WARMUP');

  // commanderDerivatives recovers funding.lastFundingRate when top-level fundingRate is null
  const cd = spLib.commanderDerivatives({
    derivatives: { available: true, asOf: now - 100, fundingRate: null, funding: { lastFundingRate: 0.00012, nextFundingTime: now + 3600000, markPrice: 0.132, indexPrice: 0.1319 } }
  }, null, now);
  assert.equal(Number(cd.funding.ratePct.toFixed(4)), 0.012);
  assert.equal(cd.funding.nextFundingTime, now + 3600000);

  // HOLD_UNCERTAIN + SYSTEM_AUTO_PARTIAL + KAR_MERDIVENI attribution separated cleanly in finalize()
  const root = makeRoot('sp-u2-attr-');
  spLib.writeConfig(root, { enabled: true, test: true, live: false, jevManageMaxCalls: 2 });
  const trState = {
    now: Date.parse('2026-12-20T22:01:15.351Z'), sym: 'USELESSUSDT', levCalls: [], orders: [], stopCalls: [], cancelCalls: [], posAmt: 0,
    trades: [
      { id: 1, orderId: 2820724948, time: Date.parse('2026-12-20T21:55:09.407Z'), side: 'SELL', qty: '2954', price: '0.13203456', realizedPnl: '0', commission: '0.195015' },
      { id: 2, orderId: 2820779194, time: Date.parse('2026-12-20T21:59:39.608Z'), side: 'BUY', qty: '1477', price: '0.13026', realizedPnl: '2.61183498', commission: '0.0962016' },
      { id: 3, orderId: 2820999999, time: Date.parse('2026-12-20T22:01:07.071Z'), side: 'BUY', qty: '1477', price: '0.13104', realizedPnl: '1.46896502', commission: '0.0967834' }
    ],
    algoStatus: { algoId: 1002, algoStatus: 'FINISHED', symbol: 'USELESSUSDT', actualOrderId: 2820999999, triggerTime: Date.parse('2026-12-20T22:01:07.071Z') }
  };
  const sp = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => trState.now, autoTimers: false,
    testMode: () => true, armed: () => true, credentials: () => ({ apiKey: 'TEST', apiSecret: 'TEST' }),
    transport: makeFakeTransport(trState)
  });
  const lot = {
    id: 'sp9927a837ec46', status: 'OPEN', mode: 'LIVE', sym: 'USELESSUSDT', side: 'SHORT',
    setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    entryOrderId: '2820724948', entryPrice: 0.13203456, initialStopPx: 0.13362, stopPx: 0.13097,
    stopAlgoId: 1002, stopPhase: 'IZ_SUREN', stopMoves: 1, merdiven: { eskiStopPx: 0.1312, stopPx: 0.13097 },
    slPct: 0.012, qty: 1477, origQty: 2954, partialDone: true, partialOrder: { reason: 'ERKEN_KISMI_KAR', orderId: 2820779194 },
    openedAt: Date.parse('2026-12-20T21:55:13.268Z'), leverage: 13, marginQuote: 30,
    jevRefereeCalls: 1,
    jevManageLog: [{
      at: Date.parse('2026-12-20T21:58:41.615Z'), actor: 'JEV_MODEL', isModelDecision: true, action: 'HOLD',
      pnlR: -0.08, reason: 'INSUFFICIENT_EVIDENCE', evidenceRef: 'DATA_QUALITY',
      decision: { contract: 'SP_JOINT_ACTION_EVIDENCE_V1', choice: 'HOLD_UNCERTAIN', confidence: 0.59 },
      requestId: '3705e3d6-da19-4221-bbb2-48aacc0cf2fb'
    }]
  };
  const fin = await sp._test.finalize(lot, 'BORSA', { detectedAt: trState.now - 100, source: 'STOP_TOUCH_FAST_POLL' });
  assert.equal(fin.ok, true);
  assert.equal(fin.why, 'KAR_STOPU');
  assert.equal(Number(fin.grossUsd.toFixed(4)), 4.0808);
  assert.equal(Number(fin.feeUsd.toFixed(4)), 0.388);
  assert.equal(Number(fin.netUsd.toFixed(4)), 3.6928);
  assert.equal(fin.managementAttribution.uncertainHoldOnly, true);
  assert.equal(fin.managementAttribution.countsAsDirectionalForecast, false);
  assert.equal(fin.managementAttribution.partialActor, 'SYSTEM_AUTO_PARTIAL');
  assert.equal(fin.managementAttribution.finalExitActor, 'SYSTEM');
  assert.equal(fin.managementAttribution.finalExitMechanism, 'KAR_MERDIVENI_STOP');
  assert.equal(fin.exitTiming.detectionSource, 'STOP_TOUCH_FAST_POLL');
  assert.equal(fin.exitTiming.exchangeFillToLocalRecordLagMs, 8280);
  assert.equal(fin.exitTiming.lagClassification, 'EXCHANGE_FILL_DETECTION_LAG_NOT_ORDER_LATENCY');
  // Duplicate finalize is rejected (single accounting & learning)
  const dup = await sp._test.finalize(lot, 'BORSA');
  assert.equal(dup.ok, false);
  assert.equal(dup.reason, 'ALREADY_FINALIZED');

  // Wire serialization check stays well under 185 KB / 192 KB with new fields
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
  let sentBody = null;
  const client = createJevClient({
    root,
    clock: () => now,
    apiKey: 'sk-or-v1-' + 'a'.repeat(40),
    fetchImpl: async (_url, init) => {
      sentBody = init.body;
      return new Response(JSON.stringify({ answers: { pos_1: { choice: 'HOLD_UNCERTAIN', confidence: 0.59 } } }), { status: 200 });
    }
  });
  const wireRes = await client.sovereignSpartacusManage({
    openPositions: [{
      id: 'sp9927a837ec46', sym: 'USELESSUSDT', side: 'SHORT',
      entry: 0.13203456, stopPx: 0.13362, slPct: 0.012, pnlR: -0.08,
      leverageAudit: { planLeverage: 17, riskAdjustedRequestedLeverage: 13, appliedLeverage: 13, exchangeConfirmed: true },
      selectionProvenance: { executionLane: 'TOP3_ARENA', laneSemantics: 'FAST_ARENA_EXECUTION_LANE_NOT_24H_TOP3_RANK', kartalAtDecision: { tier: 'ADAY', rank: 7 } },
      kartalGoz: kg,
      sourceProvenance: provNoPair
    }]
  });
  assert.equal(wireRes.ok, true);
  assert.ok(wireRes.requestBytes > 0 && wireRes.requestBytes <= 185000);
  const { expandDecisionState } = require('../jev-complete-context');
  const expanded = expandDecisionState(JSON.parse(sentBody).state);
  const posWire = expanded.record.openPositions[0];
  assert.equal(posWire.kartalGoz.windows['30s'].sourceAt, now - 200);
  assert.equal(posWire.kartalGoz.windows['30s'].ageMs, 200);
  assert.equal(posWire.sourceProvenance.spot.availabilityClass, 'PAIR_NOT_LISTED');
  assert.equal(posWire.sourceProvenance.spot.ageMs, null);
  assert.equal(posWire.sourceProvenance.committee.neutralSupport, false);
});

test('U3: 17x plan vs 13x executed leverageAudit, entryReasonTr clarity, and LIVE vs TEST confirmation', async () => {
  for (const mode of ['TEST', 'LIVE']) {
    const root = makeRoot(`sp-u3-${mode}-`);
    spLib.writeConfig(root, { enabled: true, test: mode === 'TEST', live: mode === 'LIVE', jevEnabled: false, marginQuote: 30, leverage: 10 });
    const trState = { now: BASE_T + 9407, sym: 'USELESSUSDT', levCalls: [], orders: [], stopCalls: [], cancelCalls: [], posAmt: 0, entryAvg: '0.13203456', entryFillAt: BASE_T + 9407 };
    const sp = spLib.createSpartacus({
      root, dataDir: path.join(root, 'data'), clock: () => trState.now, autoTimers: false,
      testMode: () => mode === 'TEST', armed: () => true, balance: () => ({ ok: true, available: 500 }),
      credentials: () => ({ apiKey: 'TEST', apiSecret: 'TEST' }),
      transport: makeFakeTransport(trState)
    });
    const cand = {
      sym: 'USELESSUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
      top3Agent: 'TOP3_PULLBACK_CONTINUATION', top3Trigger: 'PULSE_VACUUM_SHORT',
      px: 0.13203, stopPct: 0.012, targetPct: 0.048, stopPx: 0.13362, targetPx: 0.1257,
      safeLev: 17,
      entryReasonTr: 'Top-3 Arena • 1 dk anlık vurkaç stop geometrisi (17x)'
    };
    const res = await sp.openLot({ cand, book: { bid: 0.13203, ask: 0.13206, bq: 50000, aq: 50000 }, entryStyle: 'MARKET' });
    assert.equal(res.ok, true, JSON.stringify(res));
    const lot = sp._test.lots.get(res.id);
    assert.equal(lot.kaymaPayi.eskiLev, 17);
    assert.ok(lot.leverageAudit.planLeverage === 17);
    assert.equal(lot.leverageAudit.appliedLeverage, lot.leverage);
    assert.equal(lot.leverageAudit.exchangeConfirmed, mode === 'LIVE');
    assert.equal(lot.leverageAudit.confirmationSource, mode === 'LIVE' ? 'BINANCE_LEVERAGE_ENDPOINT_ACK' : 'TEST_SIMULATION_NOT_EXCHANGE');
    assert.ok(lot.entryReasonTr.includes(`(${lot.leverage}x yürütülen, plan 17x)`), lot.entryReasonTr);
    assert.equal(lot.planEntryReasonTr, 'Top-3 Arena • 1 dk anlık vurkaç stop geometrisi (17x)');
    assert.equal(lot.entryTiming.lagClassification, 'POST_FILL_STOP_PLACEMENT_AND_VERIFY_NOT_ENTRY_ORDER_DELAY');
  }
});

test('U4: stale markPrice (>3.5s) does not block BE stop; failed BE syncs partial stop qty safely; stop touch triggers fast posRisk poll', async () => {
  const root = makeRoot('sp-u4-');
  let t = BASE_T + 279608;
  spLib.writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: false, marginQuote: 30, leverage: 13 });
  const trState = { now: t, sym: 'USELESSUSDT', levCalls: [], orders: [], stopCalls: [], cancelCalls: [], posAmt: -5908, markPrice: 0.13030 };
  const sp = spLib.createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => t, autoTimers: false,
    testMode: () => true, armed: () => true, credentials: () => ({ apiKey: 'TEST', apiSecret: 'TEST' }),
    transport: makeFakeTransport(trState)
  });
  const lot = {
    id: 'sp_u4_partial', status: 'OPEN', mode: 'TEST', sym: 'USELESSUSDT', side: 'SHORT',
    setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    entryPrice: 0.13203456, initialStopPx: 0.13362, stopPx: 0.13362, slPct: 0.012,
    qty: 2954, origQty: 2954, lotStep: 1, minQty: 1, tickSize: 0.00001,
    stopAlgoId: 1001, openedAt: t - 266000, leverage: 13, marginQuote: 30,
    stopPhase: 'KORUMA', stopMoves: 0, partialDone: false,
    // 12s stale markPrice MUST NOT block BASABAS move
    liquidation: { available: true, markPrice: 0.13199, observedAt: t - 12000 }
  };
  sp._test.lots.set(lot.id, lot);
  sp.onPrice('USELESSUSDT', 0.13022, 0.13026, t, { symbol: 'USELESSUSDT', exchangeAt: t - 40, receivedAt: t - 20, updateId: 1, source: 'WS_BOOK' });

  const pt = await sp._test.partialTakeProfit(lot, 'ERKEN_KISMI_KAR');
  assert.equal(pt.ok, true);
  assert.equal(pt.remQty, 1477);
  assert.equal(pt.partialProtectionAudit.beMoveApplied, true);
  assert.equal(pt.partialProtectionAudit.stopQtySyncedToRemQty, true);
  assert.equal(lot.stopPhase, 'BASABAS');
  assert.equal(trState.stopCalls.at(-1).quantity, 1477);

  // Also test failed BE move (price right at BE) keeps stop qty synced to remaining qty without dropping old stop on failure
  const lot2 = {
    id: 'sp_u4_qty_sync', status: 'OPEN', mode: 'TEST', sym: 'USELESSUSDT', side: 'SHORT',
    setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    entryPrice: 0.13203456, initialStopPx: 0.13362, stopPx: 0.13362, slPct: 0.012,
    qty: 2954, origQty: 2954, lotStep: 1, minQty: 1, tickSize: 0.00001,
    stopAlgoId: 2001, openedAt: t - 266000, leverage: 13, marginQuote: 30,
    stopPhase: 'KORUMA', stopMoves: 0, partialDone: false
  };
  sp._test.lots.set(lot2.id, lot2);
  sp.onPrice('USELESSUSDT', 0.13198, 0.13202, t, { symbol: 'USELESSUSDT', exchangeAt: t - 30, receivedAt: t - 10, updateId: 2, source: 'WS_BOOK' });
  const prevStopCount = trState.stopCalls.length;
  const pt2 = await sp._test.partialTakeProfit(lot2, 'ERKEN_KISMI_KAR');
  assert.equal(pt2.partialProtectionAudit.beMoveApplied, false);
  assert.equal(pt2.partialProtectionAudit.beMoveReason, 'STOP_TOO_CLOSE_TO_PRICE');
  assert.equal(pt2.partialProtectionAudit.stopQtySyncedToRemQty, true);
  assert.equal(pt2.partialProtectionAudit.reduceOnlyExchangeProtected, true);
  assert.equal(trState.stopCalls.length, prevStopCount + 1);
  assert.equal(trState.stopCalls.at(-1).quantity, 1477);
  assert.equal(trState.stopCalls.at(-1).triggerPrice, 0.13362);
  assert.ok(lot2.pendingPostPartialBe);

  // Stop touch triggers fast positionRisk polling inside 1.5s instead of waiting full 3s
  const callsBefore = trState.posRiskCalls || 0;
  await sp.manageTick();
  assert.equal(trState.posRiskCalls, callsBefore + 1);
  t += 1200; // < 3000ms normal gate, >= 1000ms stop-touch fast gate
  trState.posAmt = 0;
  sp.onPrice('USELESSUSDT', 0.13360, 0.13365, t, { symbol: 'USELESSUSDT', exchangeAt: t - 20, receivedAt: t - 10, updateId: 5, source: 'WS_BOOK' });
  assert.equal(lot2.stopTouchFastPollAt, t, JSON.stringify({ status: lot2.status, stopPx: lot2.stopPx, stopAlgoId: lot2.stopAlgoId, curPx: lot2.curPx, last: lot2.quoteEvidence?.last, rejects: lot2.quoteRejects }));
  await sp.manageTick();
  assert.equal(trState.posRiskCalls, callsBefore + 2, 'stop touch must accelerate positionRisk poll to ~1s');
});
