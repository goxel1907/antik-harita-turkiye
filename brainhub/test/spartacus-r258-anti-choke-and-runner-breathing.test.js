'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { createSpartacus, writeConfig, SPARTACUS_VERSION } = require('../spartacus');

test('R2544.258 (1) replays live ALGOUSDT & ZKUSDT: blocks low-conf JEV_TIGHTEN & pre-partial trail choke before 1.20R partial TP', async () => {
  let now = Date.parse('2026-12-06T08:38:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r258-algo-'));
  writeConfig(root, { commanderScan: true, test: true, live: false, jevEnabled: false, marginQuote: 15, leverage: 15 });

  let lastStopTo = null;
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'T', apiSecret: 'S' }),
    fetchBook: async () => ({ bid: 0.12143, ask: 0.12145, bq: 5000, aq: 5000 }),
    transport: {
      async _fetchJson(_m, ep) {
        if (ep === '/fapi/v3/positionRisk') return [{ symbol: 'ALGOUSDT', positionAmt: '1873', positionSide: 'BOTH' }];
        return [];
      },
      async placeRunnerStop(args) { lastStopTo = args.triggerPrice; return { ok: true, algoId: 711 }; },
      async cancelAlgoOrder() { return { ok: true }; }
    }
  });

  // Exact live ALGOUSDT LONG before partial TP: entry=0.12008, slPct=0.013883, best=+1.13R (0.01569), cur=+0.81R (0.0112)
  const algoLot = {
    id: 'speeaf67ed2ada', sym: 'ALGOUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'STANDARD', top3Arena: false,
    mode: 'TEST', qty: 1873, origQty: 1873, entryPrice: 0.12008, curPx: 0.12143, curPct: 0.0112, bestPct: 0.01569, worstPct: -0.0026,
    slPct: 0.013883, stopPx: 0.12034, initialStopPx: 0.11841, targetPx: 0.12342, stopAlgoId: 710,
    stopPhase: 'BASABAS', stopMoves: 2, partialDone: false, leverage: 15, marginQuote: 15, tickSize: 0.00001, lotStep: 1, hedge: false,
    openedAt: now - 480000, status: 'OPEN'
  };
  sp._test.lots.set(algoLot.id, algoLot);

  // Feed quiet 60s ticks that previously shrank effectiveGapPct to ~0.22%
  for (let i = 0; i < 6; i++) sp.onPrice('ALGOUSDT', 0.12140 + i * 0.00001, 0.12145 + i * 0.00001, now - (5 - i) * 1000);
  algoLot.bestPct = 0.01569; // +1.13R (< 1.20R autoPartialAtR)

  // 1) Low-conf contradictory JEV_TIGHTEN (live ALGO: conf=0.25, HOLD 0.59 > TIGHTEN 0.34) MUST be ignored!
  const jRes = await sp.applyJevManage(algoLot.id, 'TIGHTEN', {
    now,
    reason: 'PROFIT_PROTECTION',
    decision: { choice: 'TIGHTEN_PROFIT', confidence: 0.25, probabilities: { HOLD_THESIS: 0.33, HOLD_UNCERTAIN: 0.26, TIGHTEN_PROFIT: 0.34 } }
  });
  assert.equal(jRes.skippedWeakTighten, true);
  assert.equal(sp.status().telemetry.weakTightenSkips, 1);
  assert.equal(algoLot.stopPx, 0.12034, 'weak JEV_TIGHTEN must NOT move stop');

  // R2544.308 KAR MERDIVENI: zirve +1,13R >= 0,80R -> stop zirve karinin %60'i (0,12121). Gercek ALGO 08:29 LONG zirve 1,17R'den
  // +0,60R ile kapandi; merdiven +0,70R'de kapatirdi. Merdiven acikken taban 0,6 x zirve, 0,12136 bogmasinin altinda kalir.
  const dM = sp._test.desiredTrail(algoLot);
  assert.ok(dM && dM.merdiven, 'Kar Merdiveni bagli olmali');
  assert.equal(dM.phase, 'IZ_SUREN');
  assert.ok(Math.abs(dM.wantPx - algoLot.entryPrice * (1 + 0.6 * 0.01569)) < 1e-9, 'merdiven tabani; got ' + dM.wantPx);
  assert.ok(dM.wantPx < 0.12136);
  sp._test.cikisGolge.merdivenKapali = { at: 1, neden: 'TEST' }; // asagidaki R258 nefes payi merdiven kapaliyken aynen gecerli

  // 2) desiredTrail during prePartialWindow (+1.13R < 1.20R) locks >= 32% of peak gain (~0.12068), NOT 0.12136!
  const d = sp._test.desiredTrail(algoLot);
  assert.ok(d, 'prePartialWindow should ratchet gently above BASABAS');
  assert.equal(d.phase, 'IZ_SUREN');
  assert.ok(d.wantPx < 0.12085, 'stop must leave breathing room below 0.12097 (+0.53R pullback), got ' + d.wantPx);
  assert.ok(d.wantPx >= algoLot.entryPrice * (1 + 0.01569 * 0.31));
  await sp._test.moveStop(algoLot, d.wantPx, d.phase, 'KAR_TAKIP');
  assert.ok(lastStopTo < 0.12085);
});

test('R2544.258 (2) replays live STRKUSDT post-partial Top-3 runner breathing room vs genuine L2 reversal tighten', () => {
  let now = Date.parse('2026-12-06T06:25:00Z');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r258-strk-'));
  writeConfig(root, { commanderScan: true, test: true, live: false, jevEnabled: false, marginQuote: 15, leverage: 11 });

  let mockSnap = {
    available: true, ageMs: 100, bid: 0.06185, ask: 0.06187,
    orderFlow: { windows: { '30s': { buyRatio: 0.55, sellRatio: 0.45, priceMoveBps: 5, trades: 20 } } }
  };
  const sp = createSpartacus({
    root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    streamSnapshotOf: () => mockSnap
  });

  // Exact live STRKUSDT LONG post-partial (+1.75R MFE, slPct=1.864%, leverage=11, quiet ticks)
  const strkRunner = {
    id: 'sp4ccef9a878f0', sym: 'STRKUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', lane: 'TOP3_ARENA', top3Arena: true,
    mode: 'TEST', qty: 1800, origQty: 2770, entryPrice: 0.06006, curPx: 0.06185, curPct: 0.0298, bestPct: 0.03262, worstPct: 0,
    slPct: 0.01864, stopPx: 0.06020, initialStopPx: 0.05894, targetPx: 0.06454, stopAlgoId: 810,
    stopPhase: 'BASABAS', stopMoves: 2, partialDone: true, leverage: 11, marginQuote: 15, tickSize: 0.00001, lotStep: 1, hedge: false,
    openedAt: now - 300000, status: 'OPEN'
  };
  for (let i = 0; i < 6; i++) sp.onPrice('STRKUSDT', 0.06184, 0.06186, now + i * 1000);
  strkRunner.bestPct = 0.03262; // +1.75R
  strkRunner.curPct = 0.0298;

  // R2544.308 KAR MERDIVENI: zirve 1,75R -> taban 0,6 x 1,75 = 1,05R (0,06124). Eski 0,06145 bogmasinin altinda, nefes 0,70R.
  const merdivenTrail = sp._test.desiredTrail(strkRunner);
  assert.ok(merdivenTrail && merdivenTrail.merdiven);
  assert.ok(Math.abs(merdivenTrail.wantPx - strkRunner.entryPrice * (1 + 0.6 * 0.03262)) < 1e-9, 'got ' + merdivenTrail.wantPx);
  assert.ok(merdivenTrail.wantPx < 0.06145);
  sp._test.cikisGolge.merdivenKapali = { at: 1, neden: 'TEST' }; // asagidaki R258 nefes payi merdiven kapaliyken

  // Normal runner trend: gap must be >= 0.92 * slPct (~0.06099), NOT choked at 0.06145!
  const runnerTrail = sp._test.desiredTrail(strkRunner);
  assert.ok(runnerTrail);
  assert.equal(runnerTrail.phase, 'IZ_SUREN');
  assert.ok(runnerTrail.wantPx > strkRunner.entryPrice * 1.0022, 'must preserve principal protection above BASABAS');
  assert.ok(runnerTrail.wantPx <= 0.06105, 'Top-3 runner must retain ~0.92R breathing room instead of choking at 0.06145, got ' + runnerTrail.wantPx);

  // If genuine L2 reversal hits, trailing gap tightens immediately via pg.effectiveGapPct!
  mockSnap = {
    available: true, ageMs: 100, bid: 0.06185, ask: 0.06187,
    orderFlow: { windows: { '30s': { buyRatio: 0.25, sellRatio: 0.75, priceMoveBps: -20, trades: 65 } }, tradeClock: { noiseBps20: 8, fast: { buyRatio: 0.22, priceMoveBps: -18 } } },
    depthDynamics: { absorption: { available: true, type: 'BUY_AGGRESSION_ABSORBED_AT_ASK' } },
    localL2: { depthImbalance: -0.50 }
  };
  const revTrail = sp._test.desiredTrail(strkRunner);
  assert.ok(revTrail.wantPx > runnerTrail.wantPx, 'GENUINE_REVERSAL must tighten trail sharply to protect profit');
});

test('R2544.259 (3) version identity and root deploy script byte-parity', () => {
  assert.equal(SPARTACUS_VERSION, 'R2544.342-SPARTACUS');
  const rootDir = path.join(__dirname, '..');
  let outerRoot = rootDir;
  while (!fs.existsSync(path.join(outerRoot, 'JEV-DEPLOY.ps1')) && path.dirname(outerRoot) !== outerRoot) outerRoot = path.dirname(outerRoot);
  assert.match(fs.readFileSync(path.join(rootDir, 'server.js'), 'utf8'), /const RUNTIME_RELEASE='R2544\.342';/);
  assert.match(fs.readFileSync(path.join(rootDir, 'office-dashboard', 'office-server.js'), 'utf8'), /2\.5\.292-R2544\.342-JEV-Brain/);
  assert.match(fs.readFileSync(path.join(rootDir, 'mobile-status.js'), 'utf8'), /mobileFeatures='R2544\.342'/);
  for (const name of ['JEV-DEPLOY.ps1', 'JEV-TEST-DEPLOY.ps1']) {
    const repoCopy = fs.readFileSync(path.join(rootDir, 'jev-brain', name), 'utf8');
    const diskCopy = fs.readFileSync(path.join(outerRoot, name), 'utf8');
    if (path.resolve(rootDir) === path.resolve('C:\\JEV-Brain\\source\\brainhub')) {
      assert.equal(repoCopy, diskCopy, name + ' root copy must stay byte-identical to source copy');
    } else {
      // Isolated development clones must not compare against the user's live root scripts.
      assert.match(repoCopy, /R2544\.342/);
    }
  }
});
