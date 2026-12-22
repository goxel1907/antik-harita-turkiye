'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const sp = require('../spartacus');
const { createCommittee } = require('../model-committee');
const { createJevClient } = require('../jev-decision');
const { expandDecisionState } = require('../jev-complete-context');

function mkTmp(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

function makeBars(now, tfMs, count, basePx = 1.0, step = 0.0004, amp = 0.0012) {
  const tf = tfMs === 60000 ? '1m' : tfMs === 180000 ? '3m' : tfMs === 300000 ? '5m' : tfMs === 900000 ? '15m' : tfMs === 1800000 ? '30m' : tfMs === 3600000 ? '1h' : '4h';
  const closedEnd = sp.expectedFrameClose(tf, now);
  const lastOpen = closedEnd - tfMs + 1;
  const out = [];
  for (let i = 0; i < count; i++) {
    const openTime = lastOpen - (count - 1 - i) * tfMs;
    const closeTime = openTime + tfMs - 1;
    const c = Number((basePx + (i - (count - 1)) * step).toFixed(6));
    const o = Number((c - step * 0.5).toFixed(6));
    out.push({
      openTime, closeTime, open: o,
      high: Number((Math.max(o, c) + amp).toFixed(6)),
      low: Number((Math.min(o, c) - amp).toFixed(6)),
      close: c, volume: 5000, quoteVolume: 5000, takerBuyQuote: 3000
    });
  }
  return out;
}

function buildFrames(now, px = 1.0, step = 0.0004) {
  const mkObs = () => ({ requestAt: now - 60, observedAt: now - 30 });
  return {
    requireShortFrames: true,
    '1m': makeBars(now, 60000, 64, px, step, 0.0008),
    '3m': makeBars(now, 180000, 64, px, step, 0.0011),
    '5m': makeBars(now, 300000, 64, px, step, 0.0015),
    '15m': makeBars(now, 900000, 64, px, step, 0.0022),
    '30m': makeBars(now, 1800000, 64, px, step, 0.0028),
    '1h': makeBars(now, 3600000, 64, px, step, 0.0035),
    '4h': makeBars(now, 14400000, 64, px, step, 0.0050),
    observations: {
      '1m': {
        requestAt: now - 60, observedAt: now - 30,
        forming: { openTime: Math.floor(now / 60000) * 60000, closeTime: Math.floor(now / 60000) * 60000 + 59999, open: px, high: px * 1.001, low: px * 0.999, close: px, last: px }
      },
      '3m': mkObs(), '5m': mkObs(), '15m': mkObs(), '30m': mkObs(), '1h': mkObs(), '4h': mkObs()
    }
  };
}

test('R306 (1) numOrNull avoids finite(null)===0 trap and buildSideComparisonEvidence presents symmetric LONG/SHORT comparison', () => {
  assert.equal(sp.SPARTACUS_VERSION, 'R2544.361-SPARTACUS');
  assert.equal(sp.numOrNull(null), null);
  assert.equal(sp.numOrNull(undefined), null);
  assert.equal(sp.numOrNull(''), null);
  assert.equal(sp.numOrNull(0), 0);
  assert.equal(sp.numOrNull('-0.1298'), -0.1298);

  const cmp = sp.buildSideComparisonEvidence({
    plans: [
      { side: 'LONG', stopBasis: '1M_VURKAC_SWING', stopPct: 0.012, feeR: 0.1, nextLiqR: 2.76 },
      { side: 'SHORT', stopBasis: '5M_SWING_3BAR', stopPct: 0.0129, feeR: 0.09, nextLiqR: 5.39 }
    ],
    unavailableSides: {},
    goxelLong: { against: 2 },
    goxelShort: { against: 0 },
    executionContexts: [
      { side: 'LONG', localTest: { roomR: 0.2351, closedTest: 'NOT_REACHED' }, mmTrapRisk: { level: 'ELEVATED', score: 0.3 }, flowContradiction: { active: false } },
      { side: 'SHORT', localTest: { roomR: 0.41, closedTest: 'NOT_REACHED' }, mmTrapRisk: { level: 'LOW', score: 0 }, flowContradiction: { active: false } }
    ],
    humanChart: {
      formations: [
        { tf: '1h', name: 'SHOOTING_STAR_REJECTION', side: 'SHORT', status: 'CONFIRMED' },
        { tf: '5m', name: 'BEARISH_HARAMI', side: 'SHORT', status: 'CONFIRMED' }
      ]
    },
    kartalGoz: { multiLevelBook: { ofi5s: 0.008, depth20Imbalance: -0.1298 } }
  });

  assert.equal(cmp.semantics, 'SYMMETRIC_SIDE_BY_SIDE_EVIDENCE_JEV_DECIDES');
  assert.equal(cmp.LONG.goxelAgainst, 2);
  assert.equal(cmp.LONG.l2BookSupport, 'OPPOSED');
  assert.deepEqual(cmp.LONG.confirmedFormationsAgainst, ['1h:SHOOTING_STAR_REJECTION', '5m:BEARISH_HARAMI']);
  assert.equal(cmp.SHORT.goxelAgainst, 0);
  assert.equal(cmp.SHORT.pool15mR, 5.39);
  assert.deepEqual(cmp.SHORT.confirmedFormationsFor, ['1h:SHOOTING_STAR_REJECTION', '5m:BEARISH_HARAMI']);
});

test('R306 (2) Free Committee fast poll tracks QUICK_TIMEOUT streak: rotates away from hanging 30s models and returns in 0ms when all seats are quick-cooling', async () => {
  let now = Date.parse('2026-12-14T08:00:00.000Z');
  let slowCalls = 0, fastCalls = 0;
  const home = mkTmp('r306-comm-');
  const healthFile = path.join(home, 'committee-health.json');
  fs.writeFileSync(healthFile, JSON.stringify({
    version: 'R2544.86-MODEL-COMMITTEE',
    at: new Date(now).toISOString(),
    health: {
      'ROUTER:nvidia/slow-thinker': { lastOk: true, ok: 5, fail: 0, consecutiveFail: 0, latencyMs: 1200, at: now - 60000 },
      'ROUTER:groq/fast-voter': { lastOk: true, ok: 5, fail: 0, consecutiveFail: 0, latencyMs: 1900, at: now - 60000 }
    }
  }));

  let fastAlsoHangs = false;
  const comm = createCommittee({
    healthFile,
    clock: () => now,
    size: 3,
    members: [
      {
        id: 'ROUTER:nvidia/slow-thinker',
        call: async () => {
          slowCalls++;
          await new Promise(r => setTimeout(r, 120));
          return { ok: true, text: '{"vote":"WAIT","why":"gec"}' };
        }
      },
      {
        id: 'ROUTER:groq/fast-voter',
        call: async () => {
          fastCalls++;
          if (fastAlsoHangs) await new Promise(r => setTimeout(r, 120));
          return { ok: true, text: '{"vote":"LONG","why":"akis guclu"}' };
        }
      }
    ]
  });

  const parse = t => { try { const j = JSON.parse(t); return { ok: true, vote: j.vote, why: j.why }; } catch { return { ok: false }; } };

  // Poll 1 & Poll 2: slow-thinker times out at 35ms -> quickTimeouts reaches 2, while fast-voter answers!
  const r1 = await comm.poll({ system: 'S', prompt: 'P', validate: t => parse(t).ok, parse, size: 2, callTimeoutMs: 35 });
  assert.equal(r1.voters, 1);
  now += 1000;
  const r2 = await comm.poll({ system: 'S', prompt: 'P', validate: t => parse(t).ok, parse, size: 2, callTimeoutMs: 35 });
  assert.equal(r2.voters, 1);
  assert.equal(slowCalls, 2);

  // Poll 3: slow-thinker is now quick-cooling for 10m (NOT called again!), yet remains healthy for 60s desk!
  now += 1000;
  const r3 = await comm.poll({ system: 'S', prompt: 'P', validate: t => parse(t).ok, parse, size: 2, callTimeoutMs: 35 });
  assert.equal(slowCalls, 2, 'hanging slow model must not waste another 4.5s slot during quick-cooldown');
  assert.equal(r3.voters, 1);
  assert.equal(comm.healthy().length, 2, 'soft quick-timeout must not mark member sick on the 60s full desk');

  // If remaining fast member also hangs twice, subsequent fast poll returns immediately in <10ms with 0 calls instead of 4.5s dead wait!
  fastAlsoHangs = true;
  await comm.poll({ system: 'S', prompt: 'P', validate: t => parse(t).ok, parse, size: 2, callTimeoutMs: 35 });
  now += 1000;
  await comm.poll({ system: 'S', prompt: 'P', validate: t => parse(t).ok, parse, size: 2, callTimeoutMs: 35 });
  now += 1000;
  const t0 = Date.now();
  const rZero = await comm.poll({ system: 'S', prompt: 'P', validate: t => parse(t).ok, parse, size: 2, callTimeoutMs: 4500 });
  const elapsed = Date.now() - t0;
  assert.equal(rZero.ok, false);
  assert.ok(elapsed < 50, `all quick-cooling seats must return in ~0ms instead of 4500ms (got ${elapsed}ms)`);

  // After 10m cooldown expires, seats automatically re-enter fast polls
  now += 10 * 60000 + 1000;
  fastAlsoHangs = false;
  const rRecovered = await comm.poll({ system: 'S', prompt: 'P', validate: t => parse(t).ok, parse, size: 2, callTimeoutMs: 35 });
  assert.equal(rRecovered.voters, 1);
});

test('R306 (3) Unconfirmed flat L1-OFI flicker (SHELL 04:29 33s SHORT) does not trigger panic escalation, while real drawdown/flow-flip triggers immediately with zero time gate', () => {
  const now = Date.parse('2026-12-14T01:30:29.000Z');
  const shellLot = {
    id: 'spbfd48602b0cb', sym: 'SHELLUSDT', side: 'SHORT', status: 'OPEN',
    slPct: 0.012, curPct: -0.0005, bestPct: 0.0004, // curR=-0.04R, bestR=+0.03R (flat!)
    lastJev: { at: now - 8000 }
  };
  const kartalIntactShort = {
    windows: {
      '30s': { valid: true, state: 'SELL_PRICE_PROGRESS', buyRatio: 0.33 },
      '120s': { valid: true, state: 'SELL_PRICE_PROGRESS', buyRatio: 0.29 }
    },
    structure: {
      '1m': { valid: true, state: 'INSIDE_PRIOR_RANGE', observations: [] },
      '3m': { valid: true, state: 'INSIDE_PRIOR_RANGE', observations: [] }
    },
    runnerExitEvidence: {
      SHORT: { state: 'TOXIC_REVERSAL_ALERT', reasons: ['L1_OFI_ADVERSE_SURGE'] }
    }
  };
  const execCtx = { flowContradiction: { active: false, buyRatio30s: 0.33, buyRatio120s: 0.29 }, mmTrapRisk: { score: 0.2, level: 'LOW' } };

  const flatTrig = sp.evaluateFastManageTrigger(shellLot, { now, kartal: kartalIntactShort, executionContext: execCtx });
  assert.equal(flatTrig.due, false, 'lone L1-OFI flicker with flat PnL (-0.04R) and intact 30s sell progress must not fire urgent exit');

  const flatDanger = sp.evaluateHybridRefereeDanger(shellLot, { executionContext: execCtx, kartalGoz: kartalIntactShort });
  assert.equal(flatDanger.signals.includes('RUNNER_TOXIC_REVERSAL_ALERT'), false);

  // Immediately triggers with ZERO waiting gate as soon as price moves <= -0.15R OR 1m breaks OR flow contradicts (even 7s after entry!)
  const realLossLot = { ...shellLot, curPct: -0.0022 }; // -0.183R
  const realTrig = sp.evaluateFastManageTrigger(realLossLot, { now, kartal: kartalIntactShort, executionContext: execCtx });
  assert.equal(realTrig.due, true);
  assert.equal(realTrig.reason, 'EVENT_SECOND_OFI_REVERSAL');
});

test('R306 (4) Tight-stop ERKEN_IPTAL floor (SHELL 05:08 0.90% stop) avoids -0.52R noise chop while preserving -0.50R cut on >=1.12% stops', () => {
  const now = Date.parse('2026-12-14T02:15:00.000Z');
  // Tight 0.90% stop at -0.52R (-0.468% move < 0.56% floor) -> NOT prematurely chopped!
  const shellTight = { status: 'OPEN', slPct: 0.009, bestPct: 0.0014, curPct: -0.00468, priceAt: now - 500 };
  assert.equal(sp.erkenIptalGerekli(shellTight, now), false, '0.90% tight stop must not cut on a 0.47% wick');
  // Same 0.90% stop at -0.64R (-0.576% move >= 0.56% floor) -> cuts before full -1R!
  assert.equal(sp.erkenIptalGerekli({ ...shellTight, curPct: -0.00576 }, now), true);

  // Standard 1.20% Top-3 stop at -0.50R (-0.60% >= 0.56%) -> exact -0.50R cut preserved (EDEN 02:57, KAIA 04:48, MOG 03:31)!
  const eden120 = { status: 'OPEN', slPct: 0.012, bestPct: 0.0005, curPct: -0.0060, priceAt: now - 500 };
  assert.equal(sp.erkenIptalGerekli(eden120, now), true);
});

test('R306 (5) HYBRID_REFEREE_CAP_TIGHTEN anti-choke (ICNT 08:41) & Free Committee EXIT_NOW + low-conf JEV HOLD_UNCERTAIN guard (FIGHT 03:04)', async () => {
  const home = mkTmp('r306-manage-');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'jev.json'), '{"enabled":true}');
  sp.writeConfig(home, { enabled: true, test: true, live: false, jevEnabled: true, committeeEnabled: true, jevManageMode: 'REFEREE', jevManageMaxCalls: 2, jevManageCooldownSec: 180 });

  let now = Date.parse('2026-12-14T05:45:00.000Z');
  let stopMoves = 0;
  let fightPx = 1.0010; // bestR=+0.49R (0.0068 / 0.0138), curR=+0.07R
  let icntPx = 0.9880;  // SHORT from 1.000, slPct=0.012 -> curR=+1.00R, bestR=+1.20R, jevRefereeCalls=2 (already at cap!)

  const jevClient = createJevClient({
    root: home,
    apiKey: 'sk-or-v1-' + 'z'.repeat(40),
    fetchImpl: async () => new Response(JSON.stringify({
      answers: {
        pos_1: {
          choice: 'HOLD_UNCERTAIN',
          confidence: 0.29,
          probabilities: { HOLD_THESIS: 0.34, HOLD_UNCERTAIN: 0.38, EXIT_STRUCTURE: 0.12, EXIT_EXECUTION: 0.03, EXIT_FLOW: 0.10, TIGHTEN_PROFIT: 0.02, PARTIAL_LEVEL: 0, PARTIAL_PROFIT: 0.01 }
        }
      },
      usage: { prompt_tokens: 42000, completion_tokens: 32 }
    }))
  });

  const bot = sp.createSpartacus({
    root: home, dataDir: path.join(home, 'data'), clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    transport: {
      async _fetchJson(_m, ep) {
        if (ep.includes('positionRisk')) {
          return [
            { symbol: 'FIGHTUSDT', positionAmt: '100', entryPrice: '1.000', markPrice: String(fightPx) },
            { symbol: 'ICNTUSDT', positionAmt: '-100', entryPrice: '1.000', markPrice: String(icntPx) }
          ];
        }
        return [];
      },
      async placeRunnerStop() { stopMoves++; return { ok: true, algoId: 900 + stopMoves }; },
      async cancelAlgoOrder() { return { ok: true }; }
    },
    fetchFrames: async (sym) => buildFrames(now, sym === 'FIGHTUSDT' ? fightPx : icntPx, -0.0004),
    fetchBook: async (sym) => {
      const p = sym === 'FIGHTUSDT' ? fightPx : icntPx;
      return { symbol: sym, bid: p, ask: Number((p * 1.0002).toFixed(6)), bq: 50000, aq: 50000, receivedAt: now - 10, exchangeAt: now - 20 };
    },
    streamSnapshotOf: (sym) => sym === 'FIGHTUSDT' ? ({
      symbol: sym, available: true, asOf: now - 20, bookAsOf: now - 20, cvdAsOf: now - 20, spreadBps: 2,
      localL2: { available: true, sequenceHealthy: true, ageMs: 25, liquidityPull: { side: 'BID', bidQuote: 15000, askQuote: 1000 } },
      orderFlow: {
        windows: {
          '30s': { trades: 50, buyRatio: 0.24, sellRatio: 0.76, priceMoveBps: -16, coverageMs: 28000, buyQuote: 4800, sellQuote: 15200 },
          '120s': { trades: 160, buyRatio: 0.55, sellRatio: 0.45, priceMoveBps: -6, coverageMs: 116000, buyQuote: 33000, sellQuote: 27000 }
        }
      }
    }) : ({
      symbol: sym, available: true, asOf: now - 20, bookAsOf: now - 20, cvdAsOf: now - 20, spreadBps: 2,
      localL2: { available: true, sequenceHealthy: true, ageMs: 25, liquidityPull: { side: 'ASK', bidQuote: 1000, askQuote: 15000 } },
      orderFlow: {
        windows: {
          '30s': { trades: 50, buyRatio: 0.72, sellRatio: 0.28, priceMoveBps: 15, coverageMs: 28000, buyQuote: 14400, sellQuote: 5600 },
          '120s': { trades: 160, buyRatio: 0.42, sellRatio: 0.58, priceMoveBps: 5, coverageMs: 116000, buyQuote: 25200, sellQuote: 34800 }
        }
      }
    }),
    microstructureOf: async (sym) => sym === 'FIGHTUSDT'
      ? ({ available: true, symbol: sym, asOf: now - 20, bookAsOf: now - 20, cvdAsOf: now - 20, state: 'TRAP_RISK_HIGH', trapReason: 'SUPPORT_WALL_PULLED', l2DepthUsd: 40000, spreadBps: 2, possibleLiquidityPulls: [{ side: 'BID', dropPct: 70 }], flow30s: { trades: 50, buyRatio: 0.24, sellRatio: 0.76, coverageMs: 28000 }, flow120s: { trades: 160, buyRatio: 0.55, sellRatio: 0.45, coverageMs: 116000 } })
      : ({ available: true, symbol: sym, asOf: now - 20, bookAsOf: now - 20, cvdAsOf: now - 20, state: 'TRAP_RISK_HIGH', trapReason: 'SUPPORT_WALL_PULLED', l2DepthUsd: 40000, spreadBps: 2, possibleLiquidityPulls: [{ side: 'ASK', dropPct: 70 }], flow30s: { trades: 50, buyRatio: 0.72, sellRatio: 0.28, coverageMs: 28000 }, flow120s: { trades: 160, buyRatio: 0.42, sellRatio: 0.58, coverageMs: 116000 } }),
    committeeManageVote: async () => ({
      voters: 3, tableSize: 4, counts: { HOLD: 0, TIGHTEN_STOP: 0, PARTIAL_TP: 0, EXIT_NOW: 3 },
      majority: 'EXIT_NOW', votes: [{ m: 'llama', vote: 'EXIT_NOW', why: 'ters akis' }], authority: 'EVIDENCE_ONLY'
    }),
    jevManage: jevClient.sovereignSpartacusManage
  });

  // FIGHT lot: bestR = +0.49R (0.0068 / 0.0138), stopPhase = 'KORUMA', stopPx = 0.9862
  bot._test.lots.set('lot-fight', {
    id: 'lot-fight', sym: 'FIGHTUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'STANDARD', top3Arena: false,
    mode: 'TEST', status: 'OPEN', openedAt: now - 300000, entryPrice: 1.000, curPx: fightPx,
    curPct: 0.0010, bestPct: 0.0068, worstPct: 0, slPct: 0.0138, qty: 100, origQty: 100, marginQuote: 40, leverage: 10,
    stopPx: 0.9862, initialStopPx: 0.9862, stopAlgoId: 301, stopPhase: 'KORUMA', tickSize: 0.0001, lotStep: 1,
    lastJev: { at: now - 40000, action: 'HOLD' }
  });

  // ICNT SHORT lot: already used 2/2 referee calls, partialDone=true, bestR=+1.42R (0.0170 / 0.012)
  bot._test.lots.set('lot-icnt-cap', {
    id: 'lot-icnt-cap', sym: 'ICNTUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    mode: 'TEST', status: 'OPEN', openedAt: now - 600000, entryPrice: 1.000, curPx: icntPx,
    curPct: 0.0118, bestPct: 0.0170, worstPct: 0, slPct: 0.012, qty: 65, origQty: 100, partialDone: true,
    marginQuote: 40, leverage: 17, stopPx: 0.9960, initialStopPx: 1.012, stopAlgoId: 302, stopPhase: 'IZ_SUREN',
    tickSize: 0.0001, lotStep: 1, jevRefereeCalls: 2, lastJevRefereeAt: now - 95000, lastJev: { at: now - 40000, action: 'TIGHTEN' }
  });

  await bot.manageTick();
  const fightAfter = bot._test.lots.get('lot-fight');
  assert.ok(fightAfter.stopPx > 0.9950, `FIGHT +0.49R with Free Committee EXIT_NOW + JEV conf=0.29 HOLD_UNCERTAIN must pull protective stop up from 0.9862 (got ${fightAfter.stopPx})`);

  const icntAfter1 = bot._test.lots.get('lot-icnt-cap');
  const capTightens1 = (icntAfter1.jevManageLog || []).filter(x => x.reason === 'HYBRID_REFEREE_CAP_TIGHTEN').length;
  assert.equal(capTightens1, 1, 'first post-cap severe danger allows 1 protective tighten');

  // 3 more ticks over the next 75 seconds without new +0.60R expansion MUST NOT keep hammering HYBRID_REFEREE_CAP_TIGHTEN 5x!
  for (let k = 0; k < 3; k++) {
    now += 25000;
    icntPx = Number((0.9882 + k * 0.0002).toFixed(4));
    await bot.manageTick();
  }
  const capTightensAfter = (bot._test.lots.get('lot-icnt-cap').jevManageLog || []).filter(x => x.reason === 'HYBRID_REFEREE_CAP_TIGHTEN').length;
  assert.equal(capTightensAfter, 1, 'HYBRID_REFEREE_CAP_TIGHTEN must NOT repeat on every tick and choke runners');
});

test('R306 (6) Dead-zone velocity-stall profit lock (+0.60R SHELL BASABAS & +0.78R EDEN 46% ratchet) and momentum-aware partial fraction (28% vs 45%)', async () => {
  const home = mkTmp('r306-trail-');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  sp.writeConfig(home, { enabled: true, test: true, live: false, jevEnabled: false });

  let now = Date.parse('2026-12-14T06:53:00.000Z');
  let flowMode = 'STALL';
  let lastOrderQty = null;

  const bot = sp.createSpartacus({
    root: home, dataDir: path.join(home, 'data'), clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    transport: {
      async _fetchJson(m, ep, opts) {
        if (m === 'POST' && ep.includes('/order')) {
          lastOrderQty = Number(opts?.params?.quantity);
          return { orderId: 777, status: 'FILLED', executedQty: String(lastOrderQty), avgPrice: '101.5' };
        }
        return [];
      },
      async placeRunnerStop() { return { ok: true, algoId: 555 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    },
    streamSnapshotOf: (sym) => flowMode === 'STALL' ? ({
      symbol: sym, available: true, asOf: now - 20, bookAsOf: now - 20, cvdAsOf: now - 20, spreadBps: 2,
      orderFlow: {
        windows: {
          '5s': { trades: 15, buyRatio: 0.35, sellRatio: 0.65, priceMoveBps: -2, coverageMs: 4500, buyQuote: 700, sellQuote: 1300 },
          '30s': { trades: 45, buyRatio: 0.38, sellRatio: 0.62, priceMoveBps: -5, coverageMs: 28000, buyQuote: 3800, sellQuote: 6200 },
          '120s': { trades: 180, buyRatio: 0.64, sellRatio: 0.36, priceMoveBps: 45, coverageMs: 116000, buyQuote: 38400, sellQuote: 21600 }
        }
      }
    }) : ({
      symbol: sym, available: true, asOf: now - 20, bookAsOf: now - 20, cvdAsOf: now - 20, spreadBps: 2,
      orderFlow: {
        windows: {
          '5s': { trades: 25, buyRatio: 0.78, sellRatio: 0.22, priceMoveBps: 18, coverageMs: 4500, buyQuote: 3900, sellQuote: 1100 },
          '30s': { trades: 80, buyRatio: 0.74, sellRatio: 0.26, priceMoveBps: 35, coverageMs: 28000, buyQuote: 14800, sellQuote: 5200 },
          '120s': { trades: 220, buyRatio: 0.70, sellRatio: 0.30, priceMoveBps: 65, coverageMs: 116000, buyQuote: 42000, sellQuote: 18000 }
        }
      }
    })
  });

  // 1) EDEN 09:51 LONG scenario: +0.78R MFE (bestPct=0.00936, slPct=0.012, 17x) facing multi-window velocity decay stall -> locks >= 45% of MFE (IZ_SUREN), not tiny +0.18R BASABAS!
  const edenLot = {
    id: 'eden-78', sym: 'EDENUSDT', side: 'LONG', top3Arena: true, status: 'OPEN',
    entryPrice: 100.0, curPx: 100.72, curPct: 0.0072, bestPct: 0.00936, slPct: 0.012,
    stopPx: 98.80, stopPhase: 'KORUMA', leverage: 17, tickSize: 0.01, lotStep: 1, qty: 100
  };
  const dEden = bot._test.desiredTrail(edenLot);
  assert.ok(dEden && dEden.phase === 'IZ_SUREN', 'velocity stall at +0.78R must activate IZ_SUREN dead-zone ratchet');
  assert.ok(dEden.wantPx >= 100.35, `expected >=38% MFE lock (>=100.35 vs BASABAS 100.22), got ${dEden.wantPx}`);

  // 2) Momentum-aware partial sizing: HIZ_TUKENISI_KISMI_KAR banks 45%, while strong-flow OTO_KISMI_KAR sells only 28% (leaving 72% runner!)
  bot._test.lots.set('lot-stall-p', { ...edenLot, id: 'lot-stall-p', qty: 100, partialDone: false });
  await bot._test.partialTakeProfit(bot._test.lots.get('lot-stall-p'), 'HIZ_TUKENISI_KISMI_KAR');
  assert.equal(lastOrderQty, 45);

  flowMode = 'STRONG';
  bot._test.lots.set('lot-strong-p', { ...edenLot, id: 'lot-strong-p', top3Arena: false, qty: 100, partialDone: false });
  await bot._test.partialTakeProfit(bot._test.lots.get('lot-strong-p'), 'OTO_KISMI_KAR');
  assert.equal(lastOrderQty, 28);
});

test('R306 (7) JOE 11:11 SHORT (DEPTH20_MISSING_OR_STALE + REST depth20 +0.1686 + 120s 67.8% BUY_PRICE_PROGRESS + 1m BREAK_UP + 15m BULLISH_HARAMI + 0.0198R floor) & negative slippageBps price-improvement autopsy sign fix', async () => {
  const home = mkTmp('r306-joe1111-');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'jev.json'), '{"enabled":true}');
  sp.writeConfig(home, { enabled: true, test: true, live: false, commanderScan: true, jevEnabled: true, committeeEnabled: false, evMinR: 0.05, jevConfMin: 0.25 });

  const now = Date.parse('2026-12-14T08:11:27.000Z');
  const closedAt = Math.floor(now / 900000) * 900000 - 1;
  let ordersSent = 0;

  // Verify buildSideComparisonEvidence exposes OPPOSED L2 + OPPOSED 120s flow even when kartalGoz.multiLevelBook is DEPTH20_MISSING_OR_STALE!
  const sc = sp.buildSideComparisonEvidence({
    plans: [
      { side: 'LONG', setup: 'JEV_COMMANDER_15M', stopBasis: '5M_SWING_3BAR', stopPct: 0.0152, feeR: 0.079, nextLiqR: 8.5 },
      { side: 'SHORT', setup: 'JEV_COMMANDER_15M', stopBasis: '5M_SWING_3BAR', stopPct: 0.0227, feeR: 0.053, nextLiqR: null }
    ],
    goxelLong: { against: 2 },
    goxelShort: { against: 2 },
    executionContexts: [
      { side: 'LONG', localTest: { roomR: 0.1185, closedTest: 'CLOSED_BEYOND' } },
      { side: 'SHORT', localTest: { roomR: 0.0198, closedTest: 'REJECTED' } }
    ],
    humanChart: { formations: [{ tf: '15m', name: 'BULLISH_HARAMI', side: 'LONG', status: 'CONFIRMED' }] },
    kartalGoz: {
      multiLevelBook: { valid: false, reason: 'DEPTH20_MISSING_OR_STALE', ofi5s: null, depth20Imbalance: null },
      structure: { '1m': { valid: true, state: 'BREAK_UP' } }
    },
    orderFlow: { LONG: { depth20Imbalance: 0.1686 }, SHORT: { depth20Imbalance: 0.1686 } },
    takerFlow: { conflictingWindows: true, windows: { '120s': { valid: true, buyPct: 67.84, trades: 154 } } }
  });
  assert.equal(sc.SHORT.l2BookSupport, 'OPPOSED');
  assert.equal(sc.SHORT.flow120sSupport, 'OPPOSED');
  assert.equal(sc.SHORT.structure1m, 'BREAK_UP');
  assert.equal(sc.LONG.l2BookSupport, 'ALIGNED');
  assert.equal(sc.LONG.flow120sSupport, 'ALIGNED');

  const jevClient = createJevClient({
    root: home,
    apiKey: 'sk-or-v1-' + 'j'.repeat(40),
    fetchImpl: async () => new Response(JSON.stringify({
      answers: {
        decision: { choice: 'SHORT', confidence: 0.68, probabilities: { WAIT: 0.20, LONG: 0.01, SHORT: 0.79 } },
        p_1r_long: { noul: 0.39 },
        p_1r_short: { noul: 0.53 },
        reason: { choice: 'FLOW', confidence: 0.27, probabilities: { STRUCTURE: 0.21, FLOW: 0.42, EXECUTION: 0.02, EDGE: 0.06, EVIDENCE: 0.29 } }
      },
      usage: { prompt_tokens: 46000, completion_tokens: 36 }
    }))
  });

  const bot = sp.createSpartacus({
    root: home, dataDir: path.join(home, 'data'), clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    transport: {
      async _fetchJson(m, ep) { if (m === 'POST' && ep.includes('/order')) ordersSent++; return []; },
      async placeRunnerStop() { return { ok: true, algoId: 1 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    },
    fetchUniverse: async () => [{ sym: 'JOEUSDT', rank: 8, tier: 'ADAY', approach: 'SHORT_WINDOW_SURGE', change24Pct: 9.68, volumeM: 56.8, velocity: -0.86 }],
    fetchFrames: async () => buildFrames(now, 0.02225, 0.0002),
    fetchBook: async () => ({ symbol: 'JOEUSDT', bid: 0.02225, ask: 0.02226, bq: 5289, aq: 2851, receivedAt: now - 15, exchangeAt: now - 35 }),
    streamSnapshotOf: () => ({
      symbol: 'JOEUSDT', available: true, asOf: now - 30, bookAsOf: now - 35, cvdAsOf: now - 25, spreadBps: 4.5,
      localL2: { available: false, sequenceHealthy: false, ageMs: 6408 },
      orderFlow: {
        windows: {
          '5s': { trades: 7, buyRatio: 0.3118, sellRatio: 0.6882, priceMoveBps: -17.9, coverageMs: 4200, buyQuote: 900, sellQuote: 2000 },
          '30s': { trades: 39, buyRatio: 0.4185, sellRatio: 0.5815, priceMoveBps: -17.9, coverageMs: 27067, buyQuote: 2944, sellQuote: 4091 },
          '120s': { trades: 154, buyRatio: 0.6784, sellRatio: 0.3216, priceMoveBps: 27.03, coverageMs: 117202, buyQuote: 24180, sellQuote: 11460 }
        }
      }
    }),
    microstructureOf: async () => ({
      available: true, symbol: 'JOEUSDT', asOf: now - 30, bookAsOf: now - 35, cvdAsOf: now - 25,
      state: 'CONTINUATION_SUPPORT_STRONG', l2DepthUsd: 32333, depth20Usd: 32333, depth20Imbalance: 0.1686, spreadBps: 8.97,
      flow30s: { trades: 39, buyRatio: 0.4185, sellRatio: 0.5815, coverageMs: 27067, buyQuote: 2944, sellQuote: 4091 },
      flow120s: { trades: 154, buyRatio: 0.6784, sellRatio: 0.3216, coverageMs: 117202, buyQuote: 24180, sellQuote: 11460 }
    }),
    goxelCheck: async (_sym, side) => ({ checked: true, ok: true, against: 2, big: 1, screens: [{ k: 'FORMASYON', a: side === 'SHORT', t: '15 dk bullish harami' }] }),
    commanderMarket: async () => ({
      plans: [
        { sym: 'JOEUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', ownerTF: '15m', stopBasis: '5M_SWING_3BAR', closedAt, safeLev: 10, px: 0.02226, stopPct: 0.01516, stopPx: 0.021922, targetPct: 0.0303, targetPx: 0.022935, feeR: 0.079, nextLiqPx: 0.02513, nextLiqR: 8.5, tp1R: 0.022598 },
        { sym: 'JOEUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', ownerTF: '15m', stopBasis: '5M_SWING_3BAR', closedAt, safeLev: 10, px: 0.02225, stopPct: 0.02265, stopPx: 0.022754, targetPct: 0.0453, targetPx: 0.021242, feeR: 0.053, nextLiqPx: null, nextLiqR: null, tp1R: 0.021746 }
      ],
      ev: {
        all: [],
        humanChart: {
          rsi15: 42,
          below: { price: 0.02224, kind: '5m:P20L+15m:LIQ_LONGS', bps: -6.74 },
          above: { price: 0.02230, kind: '15m:LIQ_LONGS+5m:FVG_BEAR', bps: 20.22 },
          formations: [{ tf: '15m', name: 'BULLISH_HARAMI', side: 'LONG', status: 'CONFIRMED' }]
        }
      }
    }),
    jevCommander: jevClient.sovereignSpartacusEntry
  });

  await bot.scanTick();
  assert.equal(ordersSent, 0, 'JOE 11:11 SHORT into 0.0198R unbroken support with 15m BULLISH_HARAMI + REST depth20 +0.1686 + 120s 67.8% BUY_PRICE_PROGRESS must be blocked');

  // Verify buildAutopsy sign fix: favorable price improvement (slippageBps = -12.3 bps) is NOT diagnosed as adverse slippage, while +13.5 bps IS!
  const negSlipRow = bot._test.brain.record({ id: 'joe-neg-slip', sym: 'JOEUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', mode: 'LIVE', fillsVerified: true, exitQuantityComplete: true, netUsd: -4.22, rMultiple: -0.47, mfeR: 0.01, slippageBps: -12.3, goxelAgainst: 2, why: 'JEV_CIK' });
  assert.match(negSlipRow.diagnosis, /Goxel aleyhteyken girildi \(2 ekran karşı\)/, 'negative slippageBps (-12.3 price improvement) must not mask Goxel conflict diagnosis');
  const posSlipRow = bot._test.brain.record({ id: 'real-pos-slip', sym: 'JOEUSDT', side: 'SHORT', setup: 'JEV_COMMANDER_15M', mode: 'LIVE', fillsVerified: true, exitQuantityComplete: true, netUsd: -4.22, rMultiple: -0.47, mfeR: 0.01, slippageBps: 13.5, goxelAgainst: 2, why: 'JEV_CIK' });
  assert.match(posSlipRow.diagnosis, /Giriş kayması yüksek \(13\.5 bps\)/, 'positive adverse slippageBps >= 12 still diagnosed accurately');
});


