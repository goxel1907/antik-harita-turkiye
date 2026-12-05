'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const { StreamingMarket } = require('../market');
const { createCommittee, PROBE_SYSTEM } = require('../model-committee');
const { loadCleanKnowledge } = require('../spartacus');
const { selectCoinResearch } = require('../spartacus-market-evidence');

test('R2544.243 depthSoftContext and marketStream.snapshot expose real 20-level bid/ask USD depth for l2DepthUsd', () => {
  const now = 1796429350000;
  const stream = new StreamingMarket({ now: () => now, WebSocketImpl: null });
  stream.ensureSymbol('SOXSUSDT');
  stream.ingest({ e: 'bookTicker', E: now - 100, s: 'SOXSUSDT', b: '45.00', B: '100', a: '45.01', A: '120' });
  stream.ingest({
    e: 'depthUpdate', E: now - 50, s: 'SOXSUSDT',
    b: [['45.00', '200'], ['44.99', '300']],
    a: [['45.01', '150'], ['45.02', '250']]
  });
  const snap = stream.snapshot('SOXSUSDT', now);
  assert.equal(snap.available, true);
  assert.ok(snap.depthSoftContext.bidTotalUsd > 22000);
  assert.ok(snap.depthSoftContext.askTotalUsd > 17900);
  assert.equal(snap.depth20BidNotional, snap.depthSoftContext.bidTotalUsd);
  assert.equal(snap.depth20AskNotional, snap.depthSoftContext.askTotalUsd);
  const l2DepthUsd = Math.min(snap.depth20BidNotional, snap.depth20AskNotional);
  assert.ok(l2DepthUsd > 17900);
});

test('R2544.243 committee.poll with callTimeoutMs prioritizes fastest healthy free models instead of slow registration-order seats', async () => {
  let t = 1000000;
  const clock = () => t;
  const latencies = { 'A:slow1': 45000, 'B:slow2': 60000, 'C:fast1': 1200, 'D:fast2': 2400 };
  const asked = [];
  const members = Object.entries(latencies).map(([id, ms]) => ({
    id,
    call: async ({ system }) => {
      if (system === PROBE_SYSTEM) { t += ms; return { ok: true, text: '{"ok":true}' }; }
      asked.push(id);
      return { ok: true, text: '{"vote":"WAIT","why":"test"}' };
    }
  }));
  const c = createCommittee({ members, size: 2, clock });
  await c.probe({ force: true });
  const r = await c.poll({
    system: 's', prompt: '{}',
    validate: txt => txt.includes('WAIT'),
    parse: txt => ({ ok: true, ...JSON.parse(txt) }),
    size: 2, callTimeoutMs: 15000
  });
  assert.equal(r.voters, 2);
  assert.deepEqual(asked.sort(), ['C:fast1', 'D:fast2']);
});

test('R2544.243 loadCleanKnowledge filters "do not contain any information" negative stubs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-kb-clean-'));
  fs.writeFileSync(path.join(dir, 'jev-knowledge.json'), JSON.stringify({
    entries: [
      { topic: 'BULLISH_ENGULFING', summary: 'The verified source excerpts provided do not contain any information about the BULLISH_ENGULFING pattern.' },
      { topic: 'THREE_WHITE_SOLDIERS', summary: 'The provided source excerpts do not contain any information regarding THREE_WHITE_SOLDIERS.' },
      { topic: 'MORNING_STAR', summary: 'A three-candle bullish reversal pattern forming after a downtrend with strong confirmation close.' }
    ]
  }));
  const kb = loadCleanKnowledge(dir);
  assert.equal(kb.usable, 1);
  assert.equal(kb.filteredStubs, 2);
  assert.equal(kb.entries[0].topic, 'MORNING_STAR');
});

test('R2544.243 selectCoinResearch delivers unique coin-matched research, deduplicates localResearch, and keeps role-relevant GitHub repos', () => {
  const refs = [
    { topic: 'INVERSE_HEAD_AND_SHOULDERS', family: 'PATTERN', verifiedAt: '2026-11-17', summary: 'Reversal head and shoulders pattern definition.', keyPoints: ['Neckline break'], sourceUrls: ['https://en.wikipedia.org/wiki/Head_and_shoulders'] },
    { topic: 'BEARISH_ENGULFING', family: 'PATTERN', verifiedAt: '2026-11-10', summary: 'Two-candle bearish reversal engulfing prior bullish body.', keyPoints: ['Bearish body engulfs prior'], sourceUrls: ['https://en.wikipedia.org/wiki/Candlestick_pattern'] },
    { topic: 'MORNING_STAR', family: 'PATTERN', verifiedAt: '2026-11-09', summary: 'Three-candle bullish reversal after decline.', keyPoints: ['Strong third candle'], sourceUrls: ['https://en.wikipedia.org/wiki/Morning_star'] },
    { topic: 'VOLATILITY_COMPRESSION', family: 'REGIME', verifiedAt: '2026-11-08', summary: 'Narrowing range preceding directional expansion.', keyPoints: ['Bollinger squeeze'], sourceUrls: ['https://en.wikipedia.org/wiki/Bollinger_Bands'] },
    { topic: 'BULLISH_ENGULFING', family: 'PATTERN', verifiedAt: '2026-11-07', summary: 'The verified source excerpts provided do not contain any information about BULLISH_ENGULFING.', keyPoints: [], sourceUrls: [] }
  ];
  const local = [
    { topic: 'BEARISH_ENGULFING', rule: 'Duplicate of verified BEARISH_ENGULFING entry that should not repeat.', source: 'github' },
    { topic: 'RISING_WEDGE', rule: 'Converging upward trendlines with weakening momentum often break downward.', source: 'github' },
    { topic: 'VOLATILITY_COMPRESSION', rule: 'Volatility contraction signals impending breakout expansion risk.', source: 'github' }
  ];
  const repos = Array.from({ length: 14 }, (_, i) => ({
    repo: `org/repo-${i}`,
    roles: i < 4 ? ['SMC', 'ORDER_BLOCK'] : i < 8 ? ['ORDER_FLOW', 'MICROSTRUCTURE'] : ['BACKTEST', 'PORTFOLIO']
  }));
  const coinA = selectCoinResearch({
    references: refs, localEntries: local, githubRepos: repos,
    chart: { formations: [{ name: 'BEARISH_ENGULFING' }, { name: 'RISING_WEDGE' }] },
    coreMarketPacket: { coreFrames: { '15m': { breakOfStructure: 'DOWN', orderBlocks: { bearish: [{ hi: 10, lo: 9 }] } } } },
    orderFlow: { LONG: { available: true } },
    maxVerified: 2, maxLocal: 2, maxGithub: 6
  });
  const coinB = selectCoinResearch({
    references: refs, localEntries: local, githubRepos: repos,
    chart: { formations: [{ name: 'MORNING_STAR' }] },
    coreMarketPacket: { coreFrames: { '15m': { readout: { squeeze: { active: true } } } } },
    maxVerified: 2, maxLocal: 2, maxGithub: 6
  });
  assert.equal(coinA.verifiedResearch[0].topic, 'BEARISH_ENGULFING');
  assert.equal(coinA.verifiedResearch[0].coinMatch, true);
  assert.equal(coinB.verifiedResearch[0].topic, 'MORNING_STAR');
  assert.notEqual(coinA.verifiedResearch[0].topic, coinB.verifiedResearch[0].topic);
  assert.ok(!coinA.verifiedResearch.some(r => r.topic === 'BULLISH_ENGULFING'), 'stub entry excluded');
  assert.ok(!coinA.localResearch.some(r => r.topic === 'BEARISH_ENGULFING'), 'no duplicate topic between verified and local');
  assert.equal(coinA.localResearch[0].topic, 'RISING_WEDGE');
  assert.equal(coinA.githubReferences.length, 6);
  // Test backward compatibility: non-roled repo arrays stay intact
  const plainRepos = Array.from({ length: 25 }, (_, i) => ({ repo: `example/repo-${i}` }));
  const keepPlain = selectCoinResearch({ githubRepos: plainRepos });
  assert.equal(keepPlain.githubReferences.length, 25);
});
