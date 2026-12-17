'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');

const sp = require('../spartacus');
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

test('R305 (1) Default REFEREE hybrid mode: 2 open positions across 4 minutes (8 routine 30s ticks) incur ZERO JEV management calls while local trailing stops still advance', async () => {
  assert.equal(sp.DEFAULT_CFG.jevManageMode, 'REFEREE');
  assert.equal(sp.normalizeConfig({}).jevManageMode, 'REFEREE');

  const home = mkTmp('r305-routine-');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'jev.json'), '{"enabled":true}');
  sp.writeConfig(home, { enabled: true, test: true, live: false, jevEnabled: true, committeeEnabled: true });

  let now = Date.parse('2026-12-14T00:40:00.000Z');
  let jevManageCalls = 0, commManageCalls = 0, stopMoves = 0;
  let skyPx = 0.04910, icntPx = 0.3490;

  const bot = sp.createSpartacus({
    root: home, dataDir: path.join(home, 'data'), clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    transport: {
      async _fetchJson(_m, ep) {
        if (ep.includes('positionRisk')) {
          return [
            { symbol: 'SKYAIUSDT', positionAmt: '1000', entryPrice: '0.04825', markPrice: String(skyPx) },
            { symbol: 'ICNTUSDT', positionAmt: '100', entryPrice: '0.3479', markPrice: String(icntPx) }
          ];
        }
        return [];
      },
      async placeRunnerStop() { stopMoves++; return { ok: true, algoId: 800 + stopMoves }; }
    },
    fetchFrames: async (sym) => buildFrames(now, sym === 'SKYAIUSDT' ? skyPx : icntPx, 0.0001),
    fetchBook: async (sym) => {
      const p = sym === 'SKYAIUSDT' ? skyPx : icntPx;
      return { symbol: sym, bid: p, ask: Number((p * 1.0002).toFixed(6)), bq: 50000, aq: 50000, receivedAt: now - 10, exchangeAt: now - 30 };
    },
    streamSnapshotOf: (sym) => ({
      symbol: sym, available: true, asOf: now - 30, bookAsOf: now - 30, cvdAsOf: now - 30, spreadBps: 2,
      orderFlow: {
        windows: {
          '30s': { trades: 40, buyRatio: 0.62, sellRatio: 0.38, priceMoveBps: 8, coverageMs: 28000, buyQuote: 12400, sellQuote: 7600 },
          '120s': { trades: 150, buyRatio: 0.60, sellRatio: 0.40, priceMoveBps: 18, coverageMs: 115000, buyQuote: 45000, sellQuote: 30000 }
        }
      }
    }),
    microstructureOf: async (sym) => ({ available: true, symbol: sym, asOf: now - 30, bookAsOf: now - 30, state: 'CONTINUATION_SUPPORT', l2DepthUsd: 60000, spreadBps: 2 }),
    committeeManageVote: async () => { commManageCalls++; return { voters: 4, counts: { HOLD: 4, TIGHTEN_STOP: 0, PARTIAL_TP: 0, EXIT_NOW: 0 }, majority: 'HOLD', votes: [] }; },
    jevManage: async () => { jevManageCalls++; return { ok: true, called: true, posActions: [] }; }
  });

  bot._test.lots.set('lot-sky', {
    id: 'lot-sky', sym: 'SKYAIUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    mode: 'TEST', status: 'OPEN', openedAt: now - 120000, entryPrice: 0.04825, curPx: skyPx,
    curPct: (skyPx - 0.04825) / 0.04825, bestPct: (skyPx - 0.04825) / 0.04825, worstPct: 0,
    slPct: 0.012, qty: 1000, origQty: 1000, marginQuote: 40, leverage: 10,
    stopPx: 0.04767, initialStopPx: 0.04767, stopAlgoId: 101, stopPhase: 'KORUMA', tickSize: 0.00001, lotStep: 1,
    lastJev: { at: now - 35000, action: 'HOLD' }
  });
  bot._test.lots.set('lot-icnt', {
    id: 'lot-icnt', sym: 'ICNTUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    mode: 'TEST', status: 'OPEN', openedAt: now - 90000, entryPrice: 0.3479, curPx: icntPx,
    curPct: (icntPx - 0.3479) / 0.3479, bestPct: (icntPx - 0.3479) / 0.3479, worstPct: 0,
    slPct: 0.012, qty: 100, origQty: 100, marginQuote: 40, leverage: 10,
    stopPx: 0.3437, initialStopPx: 0.3437, stopAlgoId: 102, stopPhase: 'KORUMA', tickSize: 0.0001, lotStep: 1,
    lastJev: { at: now - 35000, action: 'HOLD' }
  });

  // Advance 8 routine 30s intervals while SKYAI rallies past +0.80R -> local profit stop moves, 0 JEV calls!
  for (let step = 0; step < 8; step++) {
    now += 31000;
    skyPx = Number((0.04860 + step * 0.00012).toFixed(5));
    await bot.manageTick();
  }

  assert.equal(jevManageCalls, 0, 'routine 30s tracking must spend $0 JEV calls');
  assert.equal(commManageCalls, 0, 'quiet upward trend must not spam free committee either');
  assert.ok(stopMoves >= 1, 'local deterministic profit-lock stop moves still operate at 0ms');
});

test('R305 (2) Local danger -> Free Committee HOLD/TIGHTEN stays $0, while Free Committee EXIT_NOW escalates ONLY the endangered position to JEV Referee with 180s cooldown & max-2 cap', async () => {
  const home = mkTmp('r305-referee-');
  fs.mkdirSync(path.join(home, 'config'), { recursive: true });
  fs.writeFileSync(path.join(home, 'config', 'jev.json'), '{"enabled":true}');
  sp.writeConfig(home, { enabled: true, test: true, live: false, jevEnabled: true, committeeEnabled: true, jevManageMode: 'REFEREE', jevManageMaxCalls: 2, jevManageCooldownSec: 180, erkenKismi: false }); // R2544.327: eski yol

  let now = Date.parse('2026-12-14T01:00:00.000Z');
  let sentWireBodies = [];
  let jeevChoice = 'HOLD_THESIS';
  const jevClient = createJevClient({
    root: home,
    apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (_url, opts) => {
      sentWireBodies.push(opts.body);
      return new Response(JSON.stringify({
        answers: {
          pos_1: {
            choice: jeevChoice,
            confidence: 0.82,
            probabilities: { HOLD_THESIS: jeevChoice === 'HOLD_THESIS' ? 0.82 : 0.10, HOLD_UNCERTAIN: 0.05, EXIT_FLOW: jeevChoice === 'EXIT_FLOW' ? 0.80 : 0.05, EXIT_STRUCTURE: 0.03, EXIT_EXECUTION: 0, TIGHTEN_PROFIT: 0.05, PARTIAL_LEVEL: 0, PARTIAL_PROFIT: 0 }
          }
        },
        usage: { prompt_tokens: 58000, completion_tokens: 40 }
      }));
    }
  });

  let freeVoteMode = 'HOLD';
  let commCalls = 0, closedOrders = 0, stopMoves = 0;
  let icntPx = 1.0060; // bestPct=0.0085 (+0.85R -> BASABAS @ 1.0022), curPct=+0.60R (giveback 0.25R)
  let skyPx = 2.020;  // quiet healthy second position

  const bot = sp.createSpartacus({
    root: home, dataDir: path.join(home, 'data'), clock: () => now, autoTimers: false,
    testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'K', apiSecret: 'S' }), credentialsReady: () => true,
    transport: {
      async _fetchJson(m, ep) {
        if (ep.includes('positionRisk')) {
          return [
            { symbol: 'SKYAIUSDT', positionAmt: '50', entryPrice: '2.000', markPrice: String(skyPx) },
            { symbol: 'ICNTUSDT', positionAmt: '100', entryPrice: '1.000', markPrice: String(icntPx) }
          ];
        }
        if (m === 'POST' && ep.includes('/order')) { closedOrders++; return { orderId: 901, status: 'FILLED', executedQty: '100', avgPrice: String(icntPx) }; }
        return [];
      },
      async placeRunnerStop() { stopMoves++; return { ok: true, algoId: 700 + stopMoves }; },
      async cancelAlgoOrder() { return { ok: true }; }
    },
    fetchFrames: async (sym) => sym === 'ICNTUSDT' ? buildFrames(now, icntPx, -0.0005) : buildFrames(now, skyPx, 0.0004),
    fetchBook: async (sym) => {
      const p = sym === 'ICNTUSDT' ? icntPx : skyPx;
      return { symbol: sym, bid: p, ask: Number((p * 1.0002).toFixed(6)), bq: 40000, aq: 40000, receivedAt: now - 10, exchangeAt: now - 25 };
    },
    streamSnapshotOf: (sym) => sym === 'ICNTUSDT' ? ({
      symbol: sym, available: true, asOf: now - 25, bookAsOf: now - 25, cvdAsOf: now - 25, spreadBps: 2,
      localL2: { available: true, sequenceHealthy: true, ageMs: 30, liquidityPull: { side: 'BID', bidQuote: 18000, askQuote: 1000 } },
      orderFlow: {
        windows: {
          '30s': { trades: 55, buyRatio: 0.22, sellRatio: 0.78, priceMoveBps: -18, coverageMs: 28500, buyQuote: 4400, sellQuote: 15600 },
          '120s': { trades: 180, buyRatio: 0.58, sellRatio: 0.42, priceMoveBps: -8, coverageMs: 116000, buyQuote: 34800, sellQuote: 25200 }
        }
      }
    }) : ({
      symbol: sym, available: true, asOf: now - 25, bookAsOf: now - 25, cvdAsOf: now - 25, spreadBps: 2,
      orderFlow: {
        windows: {
          '30s': { trades: 40, buyRatio: 0.65, sellRatio: 0.35, priceMoveBps: 10, coverageMs: 28000, buyQuote: 13000, sellQuote: 7000 },
          '120s': { trades: 140, buyRatio: 0.63, sellRatio: 0.37, priceMoveBps: 22, coverageMs: 115000, buyQuote: 44100, sellQuote: 25900 }
        }
      }
    }),
    microstructureOf: async (sym) => sym === 'ICNTUSDT'
      ? ({ available: true, symbol: sym, asOf: now - 25, bookAsOf: now - 25, cvdAsOf: now - 25, state: 'TRAP_RISK_HIGH', trapReason: 'SUPPORT_WALL_PULLED', l2DepthUsd: 40000, spreadBps: 2, possibleLiquidityPulls: [{ side: 'BID', dropPct: 68 }], flow30s: { trades: 55, buyRatio: 0.22, sellRatio: 0.78, coverageMs: 28500 }, flow120s: { trades: 180, buyRatio: 0.58, sellRatio: 0.42, coverageMs: 116000 } })
      : ({ available: true, symbol: sym, asOf: now - 25, bookAsOf: now - 25, cvdAsOf: now - 25, state: 'CONTINUATION_SUPPORT', l2DepthUsd: 60000, spreadBps: 2 }),
    committeeManageVote: async () => {
      commCalls++;
      if (freeVoteMode === 'HOLD') return { voters: 4, tableSize: 5, counts: { HOLD: 3, TIGHTEN_STOP: 0, PARTIAL_TP: 0, EXIT_NOW: 1 }, majority: 'HOLD', votes: [], authority: 'EVIDENCE_ONLY' };
      if (freeVoteMode === 'TIGHTEN') return { voters: 4, tableSize: 5, counts: { HOLD: 1, TIGHTEN_STOP: 3, PARTIAL_TP: 0, EXIT_NOW: 0 }, majority: 'TIGHTEN_STOP', votes: [], authority: 'EVIDENCE_ONLY' };
      return { voters: 4, tableSize: 5, counts: { HOLD: 1, TIGHTEN_STOP: 0, PARTIAL_TP: 0, EXIT_NOW: 3 }, majority: 'EXIT_NOW', votes: [{ m: 'qwen', vote: 'EXIT_NOW', why: 'BID duvar cekildi ve 30sn akis ters' }], authority: 'EVIDENCE_ONLY' };
    },
    jevManage: jevClient.sovereignSpartacusManage
  });

  bot._test.lots.set('lot-sky', {
    id: 'lot-sky', sym: 'SKYAIUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    mode: 'TEST', status: 'OPEN', openedAt: now - 180000, entryPrice: 2.000, curPx: skyPx,
    curPct: 0.010, bestPct: 0.010, worstPct: 0, slPct: 0.01, qty: 50, origQty: 50, marginQuote: 40, leverage: 10,
    stopPx: 2.005, initialStopPx: 1.980, stopAlgoId: 201, stopPhase: 'BASABAS', tickSize: 0.001, lotStep: 1,
    lastJev: { at: now - 40000, action: 'HOLD' }
  });
  bot._test.lots.set('lot-icnt', {
    id: 'lot-icnt', sym: 'ICNTUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    mode: 'TEST', status: 'OPEN', openedAt: now - 180000, entryPrice: 1.000, curPx: icntPx,
    curPct: 0.0060, bestPct: 0.0085, worstPct: 0, slPct: 0.01, qty: 100, origQty: 100, marginQuote: 40, leverage: 10,
    stopBasis: '1M_VURKAC_SWING', ownerTF: '1m',
    stopPx: 0.990, initialStopPx: 0.990, stopAlgoId: 202, stopPhase: 'YARI_KORUMA', tickSize: 0.0001, lotStep: 1,
    lastJev: { at: now - 40000, action: 'HOLD' }
  });

  // 1) Danger event wakes Free Committee, Free Committee says HOLD -> $0 JEV calls!
  freeVoteMode = 'HOLD';
  await bot.manageTick();
  assert.equal(commCalls, 1, 'local reversal + wall pull must poll Free Committee');
  assert.equal(sentWireBodies.length, 0, 'Free Committee HOLD must NOT call paid JEV');

  // 2) 25s later, Free Committee says TIGHTEN_STOP -> tightens stop locally (1.0085 - 0.0050 = 1.0035 > BASABAS 1.0022), still $0 JEV calls!
  now += 25000;
  icntPx = 1.0085;
  bot._test.lots.get('lot-icnt').bestPct = 0.0092; // <0.95R so auto-partial doesn't fire; flowBad+trapHigh wakes committee
  freeVoteMode = 'TIGHTEN';
  const stopsBefore = stopMoves;
  await bot.manageTick();
  assert.equal(commCalls, 2);
  assert.equal(sentWireBodies.length, 0, 'Free Committee TIGHTEN_STOP handled locally at $0');
  // R2544.308 KAR MERDIVENI: zirve +0,85R'de iz suren stop zaten zirve karinin %60'ina (1,0051) cekildi; kurulun 1,0035 hedefi
  // daha gevsek oldugu icin yeni emir gerekmez. Sart: stop en az kurulun istedigi kadar siki ve JEV'e $0.
  const icntAfterTighten = bot._test.lots.get('lot-icnt');
  assert.ok(stopMoves > stopsBefore || icntAfterTighten.stopPx >= 1.0035, 'local stop tighten applied; stopPx=' + icntAfterTighten.stopPx);
  assert.ok(icntAfterTighten.stopPx >= 1.0035, 'stop at least as tight as Free Committee target; stopPx=' + icntAfterTighten.stopPx);

  // 3) 25s later, Free Committee alarms EXIT_NOW (3/4) -> escalates ONLY endangered ICNTUSDT to JEV Referee!
  now += 25000;
  icntPx = 1.0055;
  freeVoteMode = 'EXIT';
  jeevChoice = 'HOLD_THESIS';
  await bot.manageTick();
  assert.equal(sentWireBodies.length, 1, 'Free Committee EXIT_NOW alarm must escalate to JEV Referee');
  const firstExpanded = expandDecisionState(JSON.parse(sentWireBodies[0]).state);
  assert.equal(firstExpanded.record.openPositions.length, 1, 'ONLY the endangered position is sent, avoiding 2-position split billing');
  assert.equal(firstExpanded.record.openPositions[0].sym, 'ICNTUSDT');
  assert.equal(firstExpanded.record.openPositions[0].freeCommitteeAlarm.majority, 'EXIT_NOW');
  assert.equal(closedOrders, 0, 'JEV Referee said HOLD_THESIS so shakeout was survived');

  // 4) 30s later (inside 180s JEV Referee cooldown, minor move): even if Free Committee repeats EXIT_NOW, JEV is NOT spammed!
  now += 30000;
  icntPx = 1.0048;
  await bot.manageTick();
  assert.equal(sentWireBodies.length, 1, '180s referee cooldown prevents repeated JEV burn');

  // 5) After 185s cooldown expires, crisis persists & JEV Referee chooses EXIT_FLOW -> position closed immediately (2nd & final call)
  now += 185000;
  icntPx = 1.0020;
  jeevChoice = 'EXIT_FLOW';
  await bot.manageTick();
  assert.equal(sentWireBodies.length, 2, '2nd JEV Referee call allowed after 180s cooldown');
  assert.equal(closedOrders, 1, 'JEV Referee EXIT_FLOW closed the position');
});

test('R305 (3) spartacusCommitteeManageVote in server.js compacts position digest <4KB and never invents votes on timeout/empty', async () => {
  const srvCode = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  const start = srvCode.indexOf('async function spartacusCommitteeManageVote(');
  const end = srvCode.indexOf('const spUniverseHistory=new Map();', start);
  assert.ok(start > 0 && end > start, 'spartacusCommitteeManageVote must exist in server.js');
  const fnPart = srvCode.slice(start, end);

  let seenPromptBytes = 0;
  let callIdx = 0;
  const askManage = vm.runInNewContext('(' + fnPart.trim() + ')', {
    deskCommittee: {
      status: () => ({ members: [{ id: 'm1', healthy: true }, { id: 'm2', healthy: true }, { id: 'm3', healthy: true }, { id: 'm4', healthy: true }] }),
      poll: async (p) => {
        callIdx++;
        seenPromptBytes = Buffer.byteLength(p.prompt, 'utf8');
        if (callIdx === 1) return { votes: [] };
        return {
          votes: [
            { ok: true, member: 'ROUTER:groq/qwen', vote: p.parse('{"vote":"EXIT_NOW","why":"akis ve duvar coktu"}') },
            { ok: true, member: 'ROUTER:kr/qwen', vote: p.parse('{"vote":"EXIT_NOW","why":"1m/5m yapi kirildi"}') },
            { ok: true, member: 'OR:ernie:free', vote: p.parse('{"vote":"HOLD","why":"bekle"}') }
          ]
        };
      }
    }
  });

  const hugePos = {
    id: 'p1', sym: 'ICNTUSDT', side: 'LONG', ownerTF: '1m', stopBasis: '1M_VURKAC_SWING',
    entry: 0.3479, curPx: 0.3460, stopPx: 0.3437, targetPx: 0.3580, pnlR: -0.45, mfeR: 0.62, stopPhase: 'YARI_KORUMA',
    executionContext: { mmTrapRisk: { score: 0.85, level: 'HIGH', signals: ['SUPPORT_BID_WALL_PULLED'] }, flowContradiction: { active: true, reasons: ['STRONG_30S_SELL'] }, hugeCandles: 'x'.repeat(40000) },
    kartalGoz: { windows: { '30s': { valid: true, state: 'SELL_PRICE_PROGRESS', buyRatio: 0.21 } }, multiLevelBook: { valid: true, ofi5s: -0.68 } },
    thesisGuard: { thesisBroken: false, executionEmergency: false },
    profitGuard: { regime: 'GENUINE_REVERSAL', adversePulse: 0.61 }
  };

  assert.equal(await askManage(hugePos), null, '0 votes must return null, never fake HOLD or EXIT_NOW');
  assert.ok(seenPromptBytes > 80 && seenPromptBytes < 4000, `management advisory prompt must be <4KB (got ${seenPromptBytes}B)`);

  const res = await askManage(hugePos);
  assert.equal(res.voters, 3);
  assert.equal(res.majority, 'EXIT_NOW');
  assert.equal(res.counts.EXIT_NOW, 2);
  assert.equal(res.authority, 'EVIDENCE_ONLY');
});
