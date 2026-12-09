'use strict';
// R2544.288: KRONOS tahmini yalnız aynı incelemede yazılan gölge satıra eklenir; aynı 15 dk mumdaki ikinci inceleme ilk tahminin üstüne yazmaz.
// (09.12 14:41 canlıda FIGHTUSDT SHORT: 14:39:50 satırındaki KRONOS 0,2879, 14:41:52 incelemesinin 0,01 değeriyle ezildi.)
const test = require('node:test');
const assert = require('node:assert/strict');
const sp = require('../spartacus');

test('R288 aynı 15 dk mumda ikinci inceleme KRONOS ilk tahminini ezmez; yeni yön satırına kendi tahmini yazılır', () => {
  const st = sp.createShadowAndRegretStore({});
  const closedAt = Date.UTC(2026, 11, 9, 11, 30), at1 = closedAt + 9 * 60e3 + 50e3, at2 = closedAt + 11 * 60e3 + 52e3;
  st.recordForecasts({ sym: 'FIGHTUSDT', closedAt, packedAt: at1, plans: [{ side: 'SHORT', px: 100, stopPx: 102.6 }], forecasts: { SHORT: 0.54 }, agents: { SHORT: { JEV: 0.54 } } });
  assert.equal(st.addAgentP('FIGHTUSDT', closedAt, 'KRONOS', { LONG: null, SHORT: 0.2879 }, at1), 1);
  st.recordForecasts({ sym: 'FIGHTUSDT', closedAt, packedAt: at2, plans: [{ side: 'LONG', px: 100, stopPx: 97 }, { side: 'SHORT', px: 100, stopPx: 103 }], forecasts: { LONG: 0.38, SHORT: 0.6 }, agents: { LONG: { JEV: 0.38 }, SHORT: { JEV: 0.6 } } });
  assert.equal(st.addAgentP('FIGHTUSDT', closedAt, 'KRONOS', { LONG: 0.5303, SHORT: 0.01 }, at2), 1, 'yalnız yeni LONG satırı');
  const rows = st._rows().shadows;
  assert.equal(rows.find(r => r.side === 'SHORT').agentP.KRONOS, 0.2879, 'ilk tahmin kalır');
  assert.equal(rows.find(r => r.side === 'SHORT').agentP.JEV, 0.54);
  assert.equal(rows.find(r => r.side === 'LONG').agentP.KRONOS, 0.5303);
});

test('R288 zaman bilgisi verilmese de aynı ajanın ikinci değeri yazılmaz', () => {
  const st = sp.createShadowAndRegretStore({});
  const t0 = Date.UTC(2026, 11, 9, 12, 0);
  st.recordForecasts({ sym: 'AUSDT', closedAt: t0, packedAt: t0, plans: [{ side: 'LONG', px: 1, stopPx: 0.99 }], forecasts: { LONG: 0.5 }, agents: { LONG: { JEV: 0.5 } } });
  assert.equal(st.addAgentP('AUSDT', t0, 'KRONOS', { LONG: 0.7 }), 1);
  assert.equal(st.addAgentP('AUSDT', t0, 'KRONOS', { LONG: 0.1 }), 0);
  assert.equal(st._rows().shadows[0].agentP.KRONOS, 0.7);
});
