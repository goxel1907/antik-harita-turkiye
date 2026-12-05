'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { LocalL2Manager } = require('../local-l2');
const { liquidityCheck } = require('../spartacus');
const { prepareDecisionRequest } = require('../jev-decision');
const { expandMarketPacket } = require('../jev-wire-market');

test('R2544.246 LocalL2Manager exposes 30bps book notionals and server separates depth20Usd from l2DepthUsd so fine-tick depth20 never triggers false THIN_BOOK', async () => {
  let now = 1000;
  const l2 = new LocalL2Manager({
    now: () => now,
    snapshotLoader: async () => ({
      lastUpdateId: 100,
      bids: [['100.0', '20'], ['99.9', '30']],
      asks: [['100.1', '15'], ['100.2', '25']]
    })
  });
  const s = l2._new('BTCUSDT');
  l2.states.set('BTCUSDT', s);
  s.buffer.push({ e: 'depthUpdate', s: 'BTCUSDT', E: 1000, U: 99, u: 101, pu: 98, b: [['100.0', '20']], a: [['100.1', '15']] });
  await l2._seed('BTCUSDT');
  const snap = l2.snapshot('BTCUSDT', now, []);
  assert.equal(snap.available, true);
  assert.ok(snap.bidNotional > 4900, '30bps bidNotional exposed');
  assert.ok(snap.askNotional > 4000, '30bps askNotional exposed');

  const srv = fs.readFileSync(path.join(__dirname, '..', 'server.js'), 'utf8');
  assert.match(srv, /const l2Bid=mm\?\.localL2\?\.available\?Number\(mm\.localL2\.bidNotional\):NaN;/);
  assert.match(srv, /available:true,state,trapReason,l2DepthUsd,depth20Usd,/);

  // High-volume >=15M coin without full localL2 passes L1 >= $2.50 check instead of false $1,500 THIN_BOOK veto from a 20-tick depth slice
  const check = liquidityCheck({ bid: 1.0, ask: 1.0002, bq: 50, aq: 50, quoteVolume: 20e6, l2DepthUsd: null, notional: 350 });
  assert.equal(check.ok, true);
});

test('R2544.246 Commander packets <=48KB keep record.evidence as plain JSON (no evidence.wire) and avoid @v while oversized BIGTIME fixtures still fit', () => {
  const fixtures = require('./fixtures/r241-commanders.json');
  for (const fx of fixtures) {
    const body = structuredClone(fx.body);
    body.state.coreMarketPacket = expandMarketPacket(body.state.coreMarketPacket);
    body.state.record.evidence = expandMarketPacket(body.state.record.evidence);
    const out = prepareDecisionRequest(body);
    assert.equal(out.ok, true, fx.id + ' must fit <=48KB');
    assert.ok(out.diagnostics.bytes <= 48000);
    assert.equal(out.diagnostics.coreTruthProtected, true);
  }

  const plain = structuredClone(fixtures[0].body);
  plain.state.coreMarketPacket = expandMarketPacket(plain.state.coreMarketPacket);
  plain.state.record.evidence = expandMarketPacket(plain.state.record.evidence);
  plain.state.coreMarketPacket.chartOverlayLevels = null;
  plain.state.record.evidence.githubReferences = (plain.state.record.evidence.githubReferences || []).slice(0, 4);
  plain.state.record.evidence.localResearch = [];
  plain.state.record.evidence.verifiedResearch = [];
  const out = prepareDecisionRequest(plain);
  assert.equal(out.ok, true);
  assert.ok(out.diagnostics.bytes <= 48000, 'bytes=' + out.diagnostics.bytes);
  assert.ok(out.diagnostics.bytes > 44000, 'must exercise 44-48KB band: bytes=' + out.diagnostics.bytes);
  assert.equal(out.diagnostics.coreTruthProtected, true);
  assert.equal(out.body.state.record.evidence?.wire, undefined, 'record.evidence must stay plain human-readable JSON when <=48KB');
  assert.equal(out.body.state.coreMarketPacket?.wire?.values, undefined, 'coreMarketPacket must avoid @v when <=48KB');
});
