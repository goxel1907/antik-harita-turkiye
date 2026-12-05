'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { prepareDecisionRequest } = require('../jev-decision');
const { expandMarketPacket } = require('../jev-wire-market');
const { globalCacheValid } = require('../market');

test('R2544.245 globalCacheValid invalidates BTC cache immediately across 5m and 15m candle closes', () => {
  const close5 = 1796434499999; // 5m close
  const close15 = 1796434199999; // 15m close
  const cache = {
    at: close5 + 5000,
    result: {
      btc: {
        available: true,
        frames: { '5m': { available: true, asOf: close5 }, '15m': { available: true, asOf: close15 } }
      }
    }
  };
  // Same 5m/15m candle within 60s -> valid
  assert.equal(globalCacheValid(cache, close5 + 45000), true);
  // 1 ms past 60s -> expired
  assert.equal(globalCacheValid(cache, close5 + 65001), false);
  // 5m boundary rolled over even within 60s -> MUST invalidate immediately so benchmarkComparison never goes stale
  const nextClose5 = close5 + 300000;
  const nearBoundary = { at: nextClose5 - 10000, result: cache.result };
  assert.equal(globalCacheValid(nearBoundary, nextClose5 + 2000), false);
});

test('R2544.245 Commander packets fitting <=48KB avoid unnecessary @v value indirection while oversized packets still fit losslessly', () => {
  const fixtures = require('./fixtures/r241-commanders.json');
  // 1) All 4 oversized BIGTIME fixtures still fit <=48KB with protectedCoreTruth
  for (const fx of fixtures) {
    const body = structuredClone(fx.body);
    body.state.coreMarketPacket = expandMarketPacket(body.state.coreMarketPacket);
    body.state.record.evidence = expandMarketPacket(body.state.record.evidence);
    const out = prepareDecisionRequest(body);
    assert.equal(out.ok, true, fx.id + ' must still fit <=48KB');
    assert.ok(out.diagnostics.bytes <= 48000);
    assert.equal(out.diagnostics.coreTruthProtected, true);
  }
  // 2) A normal Commander packet fitting <=48KB stays clean (@v NOT applied unnecessarily)
  const small = structuredClone(fixtures[0].body);
  small.state.coreMarketPacket = expandMarketPacket(small.state.coreMarketPacket);
  small.state.record.evidence = expandMarketPacket(small.state.record.evidence);
  small.state.record.evidence.githubReferences = (small.state.record.evidence.githubReferences || []).slice(0, 4);
  small.state.record.evidence.localResearch = [];
  small.state.record.evidence.verifiedResearch = [];
  small.state.record.evidence.chart.formations = (small.state.record.evidence.chart.formations || []).slice(0, 2);
  small.state.record.evidence.binance.liquidations.above24h = [];
  small.state.record.evidence.binance.liquidations.below24h = [];
  const out = prepareDecisionRequest(small);
  assert.equal(out.ok, true);
  assert.ok(out.diagnostics.bytes <= 48000);
  assert.ok(out.diagnostics.bytes > 44000, 'test packet must exercise the 44KB-48KB band: ' + out.diagnostics.bytes);
  assert.equal(out.diagnostics.coreTruthProtected, true);
  assert.equal(out.body.state.coreMarketPacket?.wire?.values, undefined, 'packets <=48KB must not apply @v indirection');
  assert.equal(out.body.state.record.evidence?.wire?.values, undefined, 'evidence <=48KB must not apply @v indirection');
});
