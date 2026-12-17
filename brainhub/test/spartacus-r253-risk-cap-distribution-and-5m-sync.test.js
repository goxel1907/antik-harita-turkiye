'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const {
  createSpartacus, writeConfig, createLiveTop3Feed,
  computeTop3MaxSafeLeverage, detectTop3DistributionRegime,
  evaluateTop3ArenaSignal, buildTop3ArenaPlans,
  computeAdaptiveProfitGuard
} = require('../spartacus');
const { createJevClient, prepareDecisionRequest } = require('../jev-decision');
const { marketPacket } = require('../jev-market-packet');
const engine = require('../engine');

function makeCandles(now, ms, count = 64, base = 100, spread = 0.4, lastSpread = null, driftPerBar = 0) {
  return Array.from({ length: count }, (_, i) => {
    const ot = Math.floor(now / ms) * ms - (count - i) * ms;
    const sp = i === count - 1 && lastSpread != null ? lastSpread : spread;
    const mid = base + i * driftPerBar;
    return {
      openTime: ot, closeTime: ot + ms - 1,
      open: mid, high: mid + sp, low: mid - sp, close: mid + driftPerBar * 0.5,
      volume: 2000, quoteVolume: 200000, takerBuyQuote: 120000
    };
  });
}

test('R2544.253 computeTop3MaxSafeLeverage enforces 25% max 1R margin risk, >=1.8% liq buffer & 3.5% Top-3 stop cap', () => {
  // Exact numbers with 21% max 1R margin risk, >=1.8% liq buffer & 2.5% Top-3 stop cap
  assert.equal(computeTop3MaxSafeLeverage(0.0055), 38); // min(floor(1/0.0235)=42, floor(0.21/0.0055)=38) = 38x
  assert.equal(computeTop3MaxSafeLeverage(0.006, 25), 25); // 1m tight vurkac unlocks coin max bracket 25x
  assert.equal(computeTop3MaxSafeLeverage(0.0127), 16); // STRK 1.27% stop capped at 16x (~$4.06 1R on $20 margin)
  assert.equal(computeTop3MaxSafeLeverage(0.025), 8);   // 2.5% stop capped at 8x ($4.00 1R on $20 margin)
  assert.equal(computeTop3MaxSafeLeverage(0.0441), null); // 21% risk cap drops below min 5x
  assert.equal(computeTop3MaxSafeLeverage(0.055), null);

  // buildTop3ArenaPlans rejects 4.41% wide 15m candle stop (top3MaxStopPct tightened to 3.5%)
  const now = Date.parse('2026-12-05T19:00:00Z');
  const k15Wide = makeCandles(now, 900000, 64, 0.00165, 0.00001, 0.000075); // ~4.5% wide 15m candle
  const k5 = makeCandles(now, 300000, 64, 0.00165, 0.00007); // >4% 5m
  const blocked = {};
  const plans = buildTop3ArenaPlans({
    sym: 'CKBUSDT',
    frames: { '15m': k15Wide, '5m': k5 },
    book: { bid: 0.001649, ask: 0.001651, bq: 100000, aq: 100000 },
    cfg: { leverage: 13, minStopPct: 0.0055, maxStopPct: 0.026, minRR: 2, minLiqRoomR: 1.5, longEnabled: true, shortEnabled: true },
    uRow: { rank: 1, tier: 'TOP6', chg24: 77, highPrice: 0.00168, lowPrice: 0.00085 },
    now,
    blocked
  });
  assert.equal(plans.length, 0);
  assert.equal(blocked.LONG, 'STOP_OUT_OF_LIMITS');
  assert.equal(blocked.SHORT, 'STOP_OUT_OF_LIMITS');
});

test('R2544.253 blocks post-blowoff falling-knife LONGs (CKB -11.7% off 24h peak) and favors SHORT continuation within 48KB JEV cap', () => {
  const now = Date.parse('2026-12-05T19:05:00Z');
  // Price 0.0016969 vs 24h High 0.0019220 (-11.7% drawdown), lower highs on 15m/5m
  const k15Dist = makeCandles(now, 900000, 64, 0.00188, 0.00002, null, -0.000003);
  const k5Dist = makeCandles(now, 300000, 64, 0.00178, 0.00001, null, -0.0000015);
  const k1Tight = makeCandles(now, 60000, 30, 0.0016969, 0.000004);
  const uRow = { rank: 1, tier: 'TOP6', chg24: 78.19, highPrice: 0.0019220, lowPrice: 0.0008465 };

  const dist = detectTop3DistributionRegime({
    uRow, px: 0.0016969, humanChart: { swingState: { m15: 'BEARISH', m5: 'BEARISH' } }, frames: { '15m': k15Dist, '5m': k5Dist }, now
  });
  assert.equal(dist.postBlowoffDistribution, true);
  assert.ok(dist.drawdownFromHigh24 >= 0.11);

  // Old bug: SWEEP_REVERSAL_LONG fired on bullSweep + bidAbsorb while -11.7% off peak in distribution
  const knifeLong = evaluateTop3ArenaSignal({
    sym: 'CKBUSDT',
    uRow,
    snap: {
      available: true, ageMs: 120, bid: 0.0016965, ask: 0.0016973,
      orderFlow: { windows: { '30s': { buyRatio: 0.58, sellRatio: 0.42, priceMoveBps: 9, trades: 40 } } },
      depthDynamics: { absorption: { available: true, type: 'SELL_AGGRESSION_ABSORBED_AT_BID' } },
      observedLiquidations: { longLiquidatedQuote: 9000, shortLiquidatedQuote: 500 }
    },
    humanChart: { paCore: { sweeps15m: { long: 1, short: 0 } }, swingState: { m15: 'BEARISH', m5: 'BEARISH' } },
    frames: { '15m': k15Dist, '5m': k5Dist },
    now
  });
  assert.equal(knifeLong.triggered, false);
  assert.match(knifeLong.summaryTr, /dağıtım trendinde/i);

  // In the same distribution regime, active selling triggers SHORT continuation with distribution boost
  const shortCont = evaluateTop3ArenaSignal({
    sym: 'CKBUSDT',
    uRow,
    snap: {
      available: true, ageMs: 120, bid: 0.0016965, ask: 0.0016973,
      orderFlow: { windows: { '30s': { buyRatio: 0.37, sellRatio: 0.63, priceMoveBps: -14, trades: 45 } } },
      localL2: { depthImbalance: -0.25 }
    },
    humanChart: { swingState: { m15: 'BEARISH', m5: 'BEARISH' } },
    frames: { '15m': k15Dist, '5m': k5Dist },
    now
  });
  assert.equal(shortCont.triggered, true);
  assert.equal(shortCont.side, 'SHORT');
  assert.equal(shortCont.trigger, 'PULLBACK_SHORT');

  // buildTop3ArenaPlans blocks LONG in distribution and still builds bounded SHORT plan
  const blocked = {};
  const plans = buildTop3ArenaPlans({
    sym: 'CKBUSDT',
    frames: { '15m': k15Dist, '5m': k5Dist, '1m': k1Tight },
    book: { bid: 0.0016965, ask: 0.0016973, bq: 100000, aq: 100000 },
    cfg: { leverage: 13, minStopPct: 0.0055, maxStopPct: 0.026, minRR: 2, minLiqRoomR: 1.5, longEnabled: true, shortEnabled: true },
    uRow,
    humanChart: { swingState: { m15: 'BEARISH', m5: 'BEARISH' } },
    arenaSignal: shortCont,
    now,
    blocked
  });
  assert.equal(blocked.LONG, 'TOP3_POST_BLOWOFF_DISTRIBUTION_NO_KNIFE_LONG');
  assert.equal(plans.length, 1);
  assert.equal(plans[0].side, 'SHORT');

  // Verify JEV request stays <= 48KB with distributionRegime evidence
  const frames = { '5m': k5Dist, '15m': k15Dist, '1h': makeCandles(now, 3600000, 64, 0.0015, 0.00005), '4h': makeCandles(now, 14400000, 64, 0.0013, 0.00008) };
  const analyses = Object.fromEntries(Object.entries(frames).map(([tf, b]) => [tf, engine.structure(b, tf)]));
  const coreMarketPacket = marketPacket({ symbol: 'CKBUSDT', frames: analyses, livePrice: 0.0016969, microstructure: { available: true, bid: 0.0016965, ask: 0.0016973 } });
  const req = prepareDecisionRequest({
    state: {
      coreMarketPacket,
      record: {
        contract: 'SPARTACUS_COMMANDER_V1', symbol: 'CKBUSDT', ownerTF: '15m',
        executablePlans: { SHORT: plans[0] },
        evidence: {
          top3Arena: { active: true, rank: 1, change24Pct: 78.19, distributionRegime: 'POST_BLOWOFF_DISTRIBUTION', drawdownFromHigh24Pct: 11.71, maxSafeLev: plans[0].safeLev },
          binance: { book: { bid: 0.0016965, ask: 0.0016973 } }
        }
      }
    },
    questions: { decision: { type: 'choice', criteria: { WAIT: 'Wait', SHORT: 'Short' } } }
  });
  assert.equal(req.ok, true, req.diagnostics?.blockReason);
  assert.ok(req.diagnostics.bytes <= 48000);
  assert.equal(req.diagnostics.coreTruthProtected, true);
});

test('R2544.253 ROI-aware profit lock secures BASABAS at +14% ROI on wide stops (IDOL) and IZ_SUREN >=45% retention at +27% ROI (STRK)', async () => {
  const nowBase = Date.parse('2026-12-05T19:10:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r253-roi-'));
  writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: false, marginQuote: 20, leverage: 13, erkenKismi: false }); // R2544.327: eski yol
  const stopMoves = [];
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => nowBase, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchBook: async sym => sym === 'IDOLUSDT' ? ({ symbol:sym, receivedAt:nowBase, exchangeAt:nowBase, bid: 0.02392, ask: 0.02393, bq: 1000, aq: 1000 }) : ({ symbol:sym, receivedAt:nowBase, exchangeAt:nowBase, bid: 0.09923, ask: 0.09925, bq: 1000, aq: 1000 }),
    transport: {
      async _fetchJson() { return []; },
      async placeRunnerStop(s) { stopMoves.push(s); return { ok: true, algoId: 900 + stopMoves.length }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });

  // Case 1: IDOLUSDT wide 2.54% stop at 13x reaching +1.14% (+14.8% ROI -> only +0.45R < 0.78R): ROI floor MUST pull stop to BASABAS!
  sp._test.lots.set('lotIdol', {
    id: 'lotIdol', sym: 'IDOLUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'STANDARD', top3Arena: false,
    mode: 'LIVE', qty: 10993, origQty: 10993, entryPrice: 0.02365, curPx: 0.02392, curPct: 0.0114, bestPct: 0.0114, worstPct: 0,
    slPct: 0.02543, stopPx: 0.023048, initialStopPx: 0.023048, targetPx: 0.0249, stopAlgoId: 1,
    stopPhase: 'KORUMA', stopMoves: 0, partialDone: false, leverage: 13, marginQuote: 20,
    tickSize: 0.000001, lotStep: 1, hedge: false, openedAt: nowBase, status: 'OPEN'
  });

  // Case 2: STRKUSDT Top-3 Arena short at 19x, slPct=1.27%, bestPct=+1.46% (+27.7% ROI -> only 1.15R < 1.60R): ROI floor MUST lock IZ_SUREN >= 45% of peak!
  sp._test.lots.set('lotStrk', {
    id: 'lotStrk', sym: 'STRKUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    mode: 'LIVE', qty: 3800, origQty: 3800, entryPrice: 0.1000, curPx: 0.09925, curPct: 0.0075, bestPct: 0.0146, worstPct: 0,
    slPct: 0.0127, stopPx: 0.10127, initialStopPx: 0.10127, targetPx: 0.0949, stopAlgoId: 2,
    stopPhase: 'KORUMA', stopMoves: 0, partialDone: false, leverage: 19, marginQuote: 20,
    tickSize: 0.0001, lotStep: 1, hedge: false, openedAt: nowBase, status: 'OPEN'
  });

  await sp.manageTick();
  const idol = sp._test.lots.get('lotIdol');
  const strk = sp._test.lots.get('lotStrk');
  assert.equal(idol.stopPhase, 'BASABAS', 'IDOL at +14.8% ROI must lock break-even even on wide 2.54% stop');
  assert.ok(idol.stopPx > idol.entryPrice, 'IDOL BASABAS stop must sit above entry');
  assert.equal(strk.stopPhase, 'IZ_SUREN', 'STRK at +27.7% ROI must lock IZ_SUREN instead of waiting for +1.60R');
  assert.ok(strk.stopPx <= 0.1000 * (1 - 0.0146 * 0.45) + 0.0002, 'STRK must retain >=45% of +1.46% peak gain: ' + strk.stopPx);

  const pgStrk = computeAdaptiveProfitGuard({ lot: strk, runtime: null, snap: null, now: nowBase });
  assert.ok(pgStrk.minRetainFrac >= 0.45);
});

test('R2544.253 resolves SPARTACUS_CLOSED_5M_STALE via single fresh retry and uses /market/ws/!ticker@arr with Buffer decoding', async () => {
  // Part A: createLiveTop3Feed uses market/ws/!ticker@arr and decodes binary/Buffer frames
  let usedUrl = null, sockInstance = null;
  class MockWs {
    constructor(url) {
      usedUrl = url;
      sockInstance = this;
      this._listeners = {};
    }
    addEventListener(name, fn) { (this._listeners[name] ||= []).push(fn); }
    emit(name, ev) { for (const fn of this._listeners[name] || []) fn(ev); }
    close() {}
  }
  const nowWs = Date.parse('2026-12-05T19:15:00Z');
  const feed = createLiveTop3Feed({
    WebSocketImpl: MockWs,
    fetchImpl: async () => ({ ok: true, json: async () => [] }),
    minQuoteVolume: 15e6,
    clock: () => nowWs
  });
  await feed.start();
  assert.equal(usedUrl, 'wss://fstream.binance.com/market/ws/!ticker@arr');
  sockInstance.emit('open', {});
  const binPayload = Buffer.from(JSON.stringify([{ s: 'CKBUSDT', P: '81.5', c: '0.00175', h: '0.00192', l: '0.00085', q: '220000000' }]), 'utf8');
  sockInstance.emit('message', { data: binPayload.buffer.slice(binPayload.byteOffset, binPayload.byteOffset + binPayload.byteLength) });
  await new Promise(r => setImmediate(r));
  const snapWs = feed.snapshot();
  assert.equal(snapWs.source, 'BINANCE_WS_TICKER_ARR_1S');
  assert.equal(snapWs.top3[0].symbol, 'CKBUSDT');
  feed.stop();

  // Part B: SPARTACUS_CLOSED_5M_STALE auto-resync in scanTick / commander pipeline
  const now = Date.parse('2026-12-05T19:20:20Z'); // 20s after 5m & 15m rollover
  const staleFrames = {
    '5m': makeCandles(now - 300000, 300000, 64, 100, 0.4), // previous 5m close
    '15m': makeCandles(now, 900000, 64, 100, 0.5),
    '1h': makeCandles(now, 3600000, 64, 100, 0.8),
    '4h': makeCandles(now, 14400000, 64, 100, 1.2)
  };
  const freshFrames = {
    '5m': makeCandles(now, 300000, 64, 100, 0.4),
    '15m': makeCandles(now, 900000, 64, 100, 0.5),
    '1h': makeCandles(now, 3600000, 64, 100, 0.8),
    '4h': makeCandles(now, 14400000, 64, 100, 1.2)
  };
  const mkPacket = f => {
    const analyses = Object.fromEntries(Object.entries(f).map(([tf, b]) => [tf, engine.structure(b, tf)]));
    return marketPacket({ symbol: 'SOLUSDT', frames: analyses, livePrice: 100, microstructure: { available: true, bid: 99.99, ask: 100.01 } });
  };
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r253-5msync-'));
  writeConfig(root, { enabled: true, commanderScan: true, test: false, live: true, committeeEnabled: false, jevEnabled: true });
  fs.mkdirSync(path.join(root, 'config'), { recursive: true });
  fs.writeFileSync(path.join(root, 'config', 'jev.json'), '{"enabled":true}');
  let commanderCalled = 0;
  const freshFlagsSeen = [];
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => false, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchUniverse: async () => [{ symbol: 'SOLUSDT', tier: 'TOP6', rank: 4, priceChangePercent: '22.0', quoteVolume: '100000000' }],
    fetchFrames: async (_sym, opts) => { freshFlagsSeen.push(['frames', Boolean(opts?.fresh)]); return opts?.fresh ? freshFrames : staleFrames; },
    fetchBook: async () => ({ bid: 99.99, ask: 100.01, bq: 500, aq: 500, receivedAt: now, exchangeAt: now - 50 }),
    commanderMarket: async (_sym, opts) => { freshFlagsSeen.push(['market', Boolean(opts?.fresh)]); return mkPacket(opts?.fresh ? freshFrames : staleFrames); },
    derivativesOf: async () => ({ available: true, asOf: now, oi: { delta5mPct: 0.4 }, funding: { ratePct: 0.01 } }),
    microstructureOf: async () => ({ available: true, state: 'NEUTRAL', asOf: now, l2DepthUsd: 50000, depth20Imbalance: 0.1 }),
    commanderTradeFlow: async (_sym, asOf) => ({ available: true, source: 'BINANCE_WS', asOf, lastTradeAt: asOf - 50, windows: { '30s': { buyQuote: 50000, sellQuote: 50000, deltaQuote: 0, buyPct: 50, trades: 60 }, '120s': { buyQuote: 120000, sellQuote: 120000, deltaQuote: 0, buyPct: 50, trades: 150 } } }),
    liquidationsOf: async () => ({ ws15m: null }),
    jevCommander: async () => { commanderCalled++; return { ok: true, decision: 'WAIT', reason: 'FLOW', entryTrace: { requestId: 'req1', status: 'OK' } }; }
  });

  await sp.scanTick();
  assert.equal(commanderCalled, 1, 'stale 5m cache must auto-refresh once and reach JEV Commander instead of dropping');
  assert.ok(freshFlagsSeen.some(([kind, flag]) => kind === 'frames' && flag === true));
  assert.ok(freshFlagsSeen.some(([kind, flag]) => kind === 'market' && flag === true));
  assert.equal(sp.status().telemetry.blocked.SPARTACUS_CLOSED_5M_STALE || 0, 0);
});
