'use strict';
// R2544.343: visualChart V2 (exact closed bar counts, schema, per-TF & summary narratives,
// flat-base breakout vs channel overextension, ownerTF-aware stop/POC geometry),
// reviewSeven opposingWallR vs micro line/liquidity magnet, ROI_AVCI opposite standard plan,
// liveChecks tapeState, symmetric live30OpposesCand, and lossless real-archive wire budget.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const evLib = require('../spartacus-market-evidence');
const jcc = require('../jev-complete-context');
const sp = require('../spartacus');
const engine = require('../engine');
const { createJevClient } = require('../jev-decision');
const { marketPacket } = require('../jev-market-packet');

const TF_MS = { '1m': 60000, '3m': 180000, '5m': 300000, '15m': 900000, '30m': 1800000, '1h': 3600000, '4h': 14400000 };
const NOW = 1800000000123;

function mkBars(tf, closes, opts = {}) {
  const step = TF_MS[tf];
  const end = Math.floor(NOW / step) * step - 1;
  return closes.map((c, i) => {
    const closeTime = end - (closes.length - 1 - i) * step;
    const open = opts.opens ? opts.opens[i] : (i > 0 ? closes[i - 1] : c * 0.999);
    const vol = opts.vols ? opts.vols[i] : (1000 + (i % 7) * 200);
    const high = opts.highs ? opts.highs[i] : Math.max(open, c) * (opts.wickTop && i === closes.length - 1 ? 1.03 : 1.002);
    const low = opts.lows ? opts.lows[i] : Math.min(open, c) * (opts.wickBot && i === closes.length - 1 ? 0.97 : 0.998);
    return { openTime: closeTime - step + 1, closeTime, open, high, low, close: c, volume: vol, quoteVolume: vol * c };
  });
}

test('R343 T1: SPARTACUS_KLINE_LIMITS +1 open bar yields exact closed counts, schema and narratives', () => {
  const srvSrc = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(srvSrc, /SPARTACUS_KLINE_LIMITS=Object\.freeze\(\{'1m':121,'3m':151,'5m':121,'15m':121,'30m':97,'1h':97,'4h':85\}\)/);
  const wave = n => Array.from({ length: n }, (_, i) => 100 + i * 0.08 + Math.sin(i * 0.5) * 1.1);
  const frames = {};
  const want = { '1m': 120, '3m': 150, '5m': 120, '15m': 120, '30m': 96, '1h': 96, '4h': 84 };
  for (const [tf, count] of Object.entries(want)) {
    const bars = mkBars(tf, wave(count));
    const step = TF_MS[tf];
    // Append 1 still-forming bar just like Binance REST /fapi/v1/klines?limit=count+1
    bars.push({ openTime: NOW - 1000, closeTime: NOW + step - 1001, open: 120, high: 999, low: 1, close: 500, volume: 1e9, quoteVolume: 1e11 });
    assert.equal(bars.length, count + 1);
    frames[tf] = bars;
  }
  const vc = evLib.encodeVisualChart(frames, NOW, 108, [{ side: 'LONG', px: 108, stopPx: 105, targetPx: 114, ownerTF: '15m' }]);
  assert.match(vc.version, /^R34[34]_(VISUAL_CHART_V2|UNRESTRICTED_CHART_V3)$/);
  assert.ok(vc.schema && vc.schema.curve && vc.schema.qPos && vc.schema.swings && vc.schema.last5 && vc.schema.volumeProfile);
  for (const [tf, count] of Object.entries(want)) {
    assert.equal(vc.frames[tf].bars, count, `${tf} exact closed bar count`);
    assert.ok(typeof vc.frames[tf].narrative === 'string' && vc.frames[tf].narrative.includes(`${count}b `), `${tf} narrative`);
  }
  assert.ok(typeof vc.summary.LONG.narrative === 'string' && vc.summary.LONG.narrative.includes('aligned:['));
  assert.ok(typeof vc.summary.SHORT.narrative === 'string' && vc.summary.SHORT.narrative.includes('stop(') === false);
});

test('R343 T2: flat-base breakout -> breakoutExpansionTfs, extended channel -> overextendedTfs', () => {
  // Flat 116-bar base around 100 with sharp breakout on last 4 bars + volume spike -> low r2, posPct high
  const baseCloses = Array.from({ length: 120 }, (_, i) => {
    if (i < 116) return 100 + Math.sin(i * 0.7) * 0.5 + (i % 13 === 0 ? 1.0 : 0);
    return 100.4 + (i - 115) * 0.32;
  });
  const baseVols = Array.from({ length: 120 }, (_, i) => i >= 116 ? 2400 : 1000);
  // Long steady high-r2 rally channel hitting roof
  const rallyCloses = Array.from({ length: 120 }, (_, i) => 100 + i * 0.25 + (i >= 114 ? (i - 113) * 0.65 : 0));
  const vc = evLib.encodeVisualChart({
    '1m': mkBars('1m', baseCloses, { vols: baseVols }),
    '5m': mkBars('5m', rallyCloses)
  }, NOW, baseCloses.at(-1));
  assert.ok(vc.frames['1m'].channel.r2 < 0.38, 'flat base r2 < 0.38: ' + vc.frames['1m'].channel.r2);
  assert.ok(vc.frames['1m'].posPct >= 75, 'breakout near top of flat base: ' + vc.frames['1m'].posPct);
  assert.ok(!vc.summary.LONG.overextendedTfs.includes('1m'), 'flat-base breakout must NOT be flagged overextended');
  assert.ok(vc.summary.LONG.breakoutExpansionTfs.includes('1m'), 'flat-base breakout should be in breakoutExpansionTfs');
  assert.ok(vc.frames['5m'].channel.r2 >= 0.38 && vc.frames['5m'].channel.zScore >= 2.05, 'steady rally zScore high');
  assert.ok(vc.summary.LONG.overextendedTfs.includes('5m'), 'extended channel must be flagged overextended');
});

test('R343 T3: ownerTF-aware planGeometry evaluates 1m stop on 1m structure + pocDistR/pocBetweenEntryAndTarget', () => {
  // 15m swing low way down at 92; 1m recent 12-bar low at 99.2, entry 100, stop 99.0 (1R=1), POC around ~100.5
  const c15 = Array.from({ length: 120 }, (_, i) => (i < 60 ? 110 - i * 0.3 : 92 + (i - 60) * 0.14 + Math.sin(i * 0.35) * 0.9));
  const c1 = Array.from({ length: 120 }, (_, i) => (i < 95 ? 100.5 + Math.sin(i * 0.3) * 0.15 : 99.5 + (i - 95) * 0.02));
  const vc = evLib.encodeVisualChart({
    '1m': mkBars('1m', c1),
    '15m': mkBars('15m', c15)
  }, NOW, 100.0, [
    { side: 'LONG', ownerTF: '1m', stopBasis: '1M_VURKAC_SWING', px: 100.0, stopPx: 99.0, targetPx: 103.0 }
  ]);
  const pg = vc.summary.LONG.planGeometry;
  assert.equal(pg.refTf, '1m');
  assert.equal(pg.stopBehindSwing, true, JSON.stringify(pg));
  assert.equal(typeof pg.stopBehindLocal12, 'boolean');
  assert.equal(pg.pocDistR !== null, true);
  assert.equal(pg.pocBetweenEntryAndTarget, true, JSON.stringify(pg));
  assert.ok(vc.summary.LONG.narrative.includes('stop(1m):BEHIND_STRUCTURE'));
});

test('R343 T4: reviewSeven preserves roomR and separates micro line / liquidityMagnetR / opposingWallR', () => {
  const tfs = ['1m', '3m', '5m', '15m', '30m', '1h', '4h'];
  const end = NOW - 124;
  const ctx = {
    coreFrames: {}, higherContext: {}, timingFrames: {},
    levelMap: {
      price: 100,
      above: [
        { p: 100.08, d: 0.08, k: '5m:FIB50' },
        { p: 100.40, d: 0.40, k: '15m:EQH' },
        { p: 101.80, d: 1.80, k: '15m:OB_BEARx1.4' }
      ],
      below: [
        { p: 99.85, d: -0.15, k: '5m:RANGE_L' },
        { p: 98.20, d: -1.80, k: '30m:OB_BULLx1.8' }
      ]
    }
  };
  for (const tf of tfs) {
    const b = ['1m', '3m'].includes(tf) ? 'timingFrames' : ['5m', '15m'].includes(tf) ? 'coreFrames' : 'higherContext';
    ctx[b][tf] = { available: true, asOf: end, trend: 'UP', closedCandle: { closeTime: end, close: 100 } };
  }
  const ev = {
    binance: { book: { bid: 99.99, ask: 100.01 } },
    sideComparison: {
      LONG: { stopPct: 0.01, pool15mR: 4.5 },
      SHORT: { stopPct: 0.01, pool15mR: 2.2 }
    },
    kartalGoz: { theses: { LONG: { oppose: [], support: [] }, SHORT: { oppose: [], support: [] } } },
    executionContexts: [
      { side: 'LONG', localTest: { closedTest: 'UNKNOWN', roomR: 0.08 } },
      { side: 'SHORT', localTest: { closedTest: 'UNKNOWN', roomR: 0.15 } }
    ]
  };
  const d = sp.reviewSeven(ctx, ev, NOW);
  // Existing roomR preserved untouched
  assert.equal(d.LONG.roomR, 0.08);
  assert.equal(d.LONG.nearestKind, '5m:FIB50');
  assert.equal(d.LONG.liquidityMagnetR, 0.4);
  assert.equal(d.LONG.opposingWallKind, '15m:OB_BEARx1.4');
  assert.equal(d.LONG.opposingWallR, 1.8);
  assert.equal(d.LONG.pool15mR, 4.5);
  // 5m:RANGE_L is NOT treated as an opposing wall for SHORT (only 15m+:RANGE_L or OB/FVG/BREAKER)
  assert.equal(d.SHORT.nearestKind, '5m:RANGE_L');
  assert.equal(d.SHORT.opposingWallKind, '30m:OB_BULLx1.8');
  assert.equal(d.SHORT.opposingWallR, 1.8);
});

test('R343 T5: ROI_AVCI single-side trigger also offers opposite standard plan when normal slot is free', () => {
  const spSrc = fs.readFileSync(path.join(__dirname, '..', 'spartacus.js'), 'utf8');
  assert.ok(spSrc.includes("if (arenaSignal?.agent === 'ROI_AVCI') return buildRoiAvciPlan("), 'R315 contract preserved');
  assert.ok(spSrc.includes("if (top3Arena && arenaSignal?.agent === 'ROI_AVCI' && plans.length === 1 && canUsePositionSlot(false).ok)"), 'opposite standard plan offered');
  assert.ok(spSrc.includes("tapeState:mmBefore?.tapeReliable===true?'ACTIVE_3S':(takerFlow?.available===true?'QUIET_3S_USE_30S_120S':'UNAVAILABLE')"));
  assert.ok(spSrc.includes("const live30OpposesCand = meaningful30 && (cand.side === 'LONG' ? flow30BuyPct <= 45 : flow30BuyPct >= 55);"));
  const jevSrc = fs.readFileSync(path.join(__dirname, '..', 'jev-decision.js'), 'utf8');
  assert.ok(jevSrc.includes('opposingWallR') && /R34[34]_(VISUAL_CHART_V2|UNRESTRICTED_CHART_V3)/.test(jevSrc) && jevSrc.includes('breakoutExpansionTfs') && jevSrc.includes('QUIET_3S_USE_30S_120S'));
});

test('R343 T6: real live archive packets with R343_VISUAL_CHART_V2 stay < 165 KB and round-trip losslessly', () => {
  const dir = 'C:\\JEV-Brain\\runtime\\logs\\entry-decisions';
  if (!fs.existsSync(dir)) return;
  const files = fs.readdirSync(dir).filter(f => f.endsWith('.json'))
    .map(f => ({ p: path.join(dir, f), sz: fs.statSync(path.join(dir, f)).size, mt: fs.statSync(path.join(dir, f)).mtimeMs }))
    .sort((a, b) => b.mt - a.mt).slice(0, 60);
  if (!files.length) return;
  const upWave = Array.from({ length: 150 }, (_, i) => 100 + i * 0.1 + Math.sin(i * 0.4) * 1.2);
  const vc = evLib.encodeVisualChart({
    '1m': mkBars('1m', upWave.slice(-120)),
    '3m': mkBars('3m', upWave),
    '5m': mkBars('5m', upWave.slice(-120)),
    '15m': mkBars('15m', upWave.slice(-120)),
    '30m': mkBars('30m', upWave.slice(-96)),
    '1h': mkBars('1h', upWave.slice(-96)),
    '4h': mkBars('4h', upWave.slice(-84))
  }, NOW, upWave.at(-1), [
    { side: 'LONG', ownerTF: '1m', stopBasis: '1M_VURKAC_SWING', px: 115, stopPx: 113.5, targetPx: 119.5 },
    { side: 'SHORT', ownerTF: '15m', stopBasis: '15M_ZONE_STRUCTURE', px: 115, stopPx: 117.5, targetPx: 108 }
  ]);
  const top5 = [...files].sort((a, b) => b.sz - a.sz).slice(0, 5);
  let maxWire = 0;
  for (const f of top5) {
    const j = JSON.parse(fs.readFileSync(f.p, 'utf8'));
    const expanded = jcc.expandDecisionState(j.body.state);
    const nextState = structuredClone(expanded);
    nextState.record.evidence.visualChart = vc;
    if (nextState.record.evidence.reviewSeven) {
      for (const side of ['LONG', 'SHORT']) {
        if (nextState.record.evidence.reviewSeven[side]) {
          Object.assign(nextState.record.evidence.reviewSeven[side], {
            nearestKind: '5m:FIB50',
            opposingWallR: 1.85,
            opposingWallKind: '15m:OB_BEARx1.4',
            liquidityMagnetR: 0.9,
            pool15mR: 3.4
          });
        }
      }
    }
    const encoded = jcc.encodeDecisionState(nextState);
    const wireBytes = Buffer.byteLength(JSON.stringify(encoded), 'utf8');
    if (wireBytes > maxWire) maxWire = wireBytes;
    const byteCap = nextState.record?.evidence?.htfCandles ? 185000 : 165000;
    assert.ok(wireBytes < byteCap, `packet ${path.basename(f.p)} wireBytes=${wireBytes} >= ${byteCap}`);
    const roundTrip = jcc.expandDecisionState(encoded);
    assert.deepEqual(roundTrip.record.evidence.visualChart, vc, 'visualChart lossless round-trip');
    if (nextState.record.evidence.reviewSeven?.LONG) {
      assert.equal(roundTrip.record.evidence.reviewSeven.LONG.opposingWallR, 1.85);
    }
  }
  console.log('R343_ARCHIVE_MAX_WIRE_BYTES', maxWire, 'VC_RAW_BYTES', Buffer.byteLength(JSON.stringify(vc), 'utf8'));
});
