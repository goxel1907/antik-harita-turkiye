'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createShadowAndRegretStore } = require('../spartacus');

function makeStore(at) {
  const store = createShadowAndRegretStore({ clock: () => at });
  store.recordForecasts({
    sym: 'TESTUSDT', closedAt: at - 1, packedAt: at,
    plans: [{ side: 'LONG', px: 100, stopPx: 99 }], forecasts: { LONG: 0.6 }
  });
  return store;
}

test('R293 partial candle containing forecast time cannot label a later barrier touch', () => {
  const at = 120_000;
  const store = makeStore(at);
  store.resolveWithBars('TESTUSDT', [{ openTime: 0, closeTime: 299_999, open: 100, high: 101.2, low: 99.5, close: 100.5 }]);
  const row = store._rows().shadows[0];
  assert.equal(row.labelStatus, 'UNKNOWN_PARTIAL_CANDLE');
  assert.equal(row.resolved, true);
  assert.equal(row.hit1R, null);
  assert.equal(store.baseRate('LONG'), null);
});

test('R293 eight ambiguous rows do not create a learnable LONG base rate', () => {
  const store = createShadowAndRegretStore();
  for (let i = 0; i < 8; i++) {
    const openTime = i * 300_000, at = openTime + 60_000;
    store.recordForecasts({
      sym: 'TESTUSDT', closedAt: at - 1, packedAt: at,
      plans: [{ side: 'LONG', px: 100, stopPx: 99 }], forecasts: { LONG: 0.6 }
    });
    store.resolveWithBars('TESTUSDT', [{ openTime, closeTime: openTime + 299_999,
      open: 100, high: 101.2, low: 99.5, close: 100.5 }]);
  }
  assert.equal(store._rows().shadows.filter(r => r.labelStatus === 'UNKNOWN_PARTIAL_CANDLE').length, 8);
  assert.equal(store.baseRate('LONG'), null);
  assert.equal(store.calibrationSummary(), null);
});

test('R293 second same-candle stop and target touch is excluded from training labels', () => {
  const at = 0;
  const store = makeStore(at);
  store.resolveWithBars('TESTUSDT', [{ openTime: 0, closeTime: 299_999, open: 100, high: 101.2, low: 98.8, close: 100 }]);
  const row = store._rows().shadows[0];
  assert.equal(row.labelStatus, 'UNKNOWN_INTRABAR_ORDER');
  assert.equal(row.hit1R, null);
  assert.equal(store._rows().shadows.filter(x => x.resolved && x.labelStatus === 'TARGET').length, 0);
});

test('R293 only a post-forecast unambiguous target hit becomes a versioned training label', () => {
  const at = 0;
  const store = makeStore(at);
  store.resolveWithBars('TESTUSDT', [
    { openTime: 0, closeTime: 299_999, open: 100, high: 100.5, low: 99.5, close: 100.1 },
    { openTime: 300_000, closeTime: 599_999, open: 100.1, high: 101.2, low: 100, close: 101 }
  ]);
  const row = store._rows().shadows[0];
  assert.equal(row.labelVersion, 2);
  assert.equal(row.labelStatus, 'TARGET');
  assert.equal(row.hit1R, true);
});

test('R293 market-data gaps invalidate a later apparent barrier result', () => {
  const store = makeStore(0);
  store.resolveWithBars('TESTUSDT', [
    { openTime: 0, closeTime: 299_999, open: 100, high: 100.5, low: 99.5, close: 100 },
    { openTime: 600_000, closeTime: 899_999, open: 100, high: 101.2, low: 100, close: 101 }
  ]);
  const row = store._rows().shadows[0];
  assert.equal(row.labelStatus, 'UNKNOWN_DATA_GAP');
  assert.equal(row.hit1R, null);
  assert.equal(store.baseRate('LONG'), null);
});

test('R293 complete four-hour path with neither barrier is a horizon miss', () => {
  const store = makeStore(0);
  const bars = Array.from({ length: 49 }, (_, i) => ({
    openTime: i * 300_000, closeTime: i * 300_000 + 299_999,
    open: 100, high: 100.5, low: 99.5, close: 100
  }));
  store.resolveWithBars('TESTUSDT', bars);
  const row = store._rows().shadows[0];
  assert.equal(row.labelStatus, 'HORIZON');
  assert.equal(row.hit1R, false);
});

test('R293 a barrier touched only in the candle crossing the 4h horizon is not backdated', () => {
  const store = makeStore(60_000);
  const bars = Array.from({ length: 49 }, (_, i) => ({
    openTime: i * 300_000, closeTime: i * 300_000 + 299_999,
    open: 100, high: i === 48 ? 101.2 : 100.5, low: 99.5, close: 100
  }));
  store.resolveWithBars('TESTUSDT', bars);
  const row = store._rows().shadows[0];
  assert.equal(row.labelStatus, 'UNKNOWN_PARTIAL_HORIZON');
  assert.equal(row.hit1R, null);
  assert.equal(store.calibrationSummary(), null);
});

test('R293 legacy labels are ignored until they are measured with the new event rules', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'r293-labels-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'spartacus'); fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'spartacus-shadow-p1r.json'), JSON.stringify([
    { id: 'legacy', sym: 'TESTUSDT', side: 'LONG', resolved: true, hit1R: true, p1R: 0.99 }
  ]));
  const store = createShadowAndRegretStore({ dataDir: root });
  assert.equal(store.baseRate('LONG'), null);
  assert.equal(store.calibrationSummary(), null);
});
