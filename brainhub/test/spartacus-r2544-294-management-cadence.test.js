'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createSpartacus, writeConfig, normalizeConfig, DEFAULT_CFG, jevPositionReviewDue } = require('../spartacus');

test('open-position control loop defaults to 10 seconds and caps longer saved values', () => {
  assert.equal(DEFAULT_CFG.manageEverySec, 10);
  assert.equal(normalizeConfig({ manageEverySec: 60 }).manageEverySec, 10);
});

test('routine JEV position review is capped at 30 seconds', () => {
  const t = 100_000;
  const lot = { status: 'OPEN', lastJev: { at: t }, slPct: 0.01, curPct: 0, bestPct: 0 };
  assert.equal(jevPositionReviewDue(lot, t + 29_999), false);
  assert.equal(jevPositionReviewDue(lot, t + 30_000), true);
});

test('profit giveback and adverse pulse trigger earlier JEV review after 15 seconds', () => {
  const t = 100_000;
  const giveback = { status: 'OPEN', lastJev: { at: t }, slPct: 0.01, curPct: 0.0125, bestPct: 0.015 };
  assert.equal(jevPositionReviewDue(giveback, t + 15_000), true);
  const adverse = { status: 'OPEN', lastJev: { at: t }, slPct: 0.01, curPct: 0.009, bestPct: 0.009 };
  assert.equal(jevPositionReviewDue(adverse, t + 15_000, 0.3999), false);
  assert.equal(jevPositionReviewDue(adverse, t + 15_000, 0.4), true);
});

test('closed trade preserves partial exit trigger and acknowledged order details', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r294-partial-close-'));
  writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: false });
  let now = 100_000;
  const sp = createSpartacus({ root, dataDir: path.join(root, 'data'), autoTimers: false,
    clock: () => now, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'FAKE', apiSecret: 'FAKE' }),
    transport: { async _fetchJson(_method, endpoint) {
      if (endpoint.endsWith('userTrades')) return [{ id: 2, orderId: 2, time: 99_000, side: 'SELL', qty: '10', price: '102', realizedPnl: '20', commission: '.1' }];
      return [];
    }, async cancelAlgoOrder() { return { ok: true }; } }
  });
  const lot = { id: 'partial-close', mode: 'TEST', sym: 'SOLUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M',
    status: 'OPEN', openedAt: 99_000, entryPrice: 100, origQty: 10, qty: 6, partialDone: true,
    partialOrder: { reason: 'OTO_KISMI_KAR', orderId: 77, clientOrderId: 'SPPpartial-close', requestedQty: 4,
      executedQty: '4', status: 'FILLED', avgPrice: '102', updateTime: 99_500, recordedAt: 99_500 },
    partialRealized: { verified: true, netUsd: 7.1 }, entryOrderId: null, stopAlgoId: null,
    marginQuote: 10, leverage: 10, slPct: 0.02, stopPx: 98, initialStopPx: 98, stopPhase: 'IZ_SUREN', stopMoves: 1 };
  sp._test.lots.set(lot.id, lot);
  await sp._test.finalize(lot, 'KAR_STOPU');
  const closed = sp.status().recentTrades.find(x => x.id === lot.id);
  assert.equal(closed.partialExecution.reason, 'OTO_KISMI_KAR');
  assert.equal(closed.partialExecution.orderId, 77);
  assert.equal(closed.partialExecution.requestedQty, 4);
  assert.equal(closed.partialExecution.executedQty, 4);
  assert.equal(closed.partialExecution.status, 'FILLED');
  assert.equal(closed.partialExecution.avgPrice, 102);
  assert.deepEqual(closed.partialExecution.realized, { verified: true, netUsd: 7.1 });
});
