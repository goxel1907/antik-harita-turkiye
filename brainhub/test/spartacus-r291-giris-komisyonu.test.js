'use strict';
// R2544.291: kapanışta giriş komisyonu, giriş dolumu açılış saatinden 2 sn'den önceyse sayılmıyordu (09.12: 232 CANLI işlemin 56'sı, ~10,6 $).
// Düzeltme: giriş emrinin dolumları emir kimliğiyle ayrıca çekilir; aynı dolum iki kez sayılmaz.
const test = require('node:test'), assert = require('node:assert/strict'), fs = require('node:fs'), path = require('node:path'), os = require('node:os');
const { createSpartacus, writeConfig } = require('../spartacus');

function kur({ girisZamaniFark, entryOrderId = '777', girisSorgusuHata = false }) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'sp-r291-'));
  writeConfig(root, { enabled: true, test: true, live: false, jevEnabled: false });
  let now = 1796372150000; const sorgular = [];
  const openedAt = now - 60000;
  const giris = { id: 5001, orderId: 777, time: openedAt + girisZamaniFark, side: 'BUY', qty: '1', price: '100', realizedPnl: '0', commission: '0.05', commissionAsset: 'USDT' };
  const cikis = { id: 5002, orderId: 12, time: now - 1000, side: 'SELL', qty: '1', price: '101', realizedPnl: '1', commission: '0.0505', commissionAsset: 'USDT' };
  const sp = createSpartacus({ root, dataDir: path.join(root, 'data'), clock: () => now, autoTimers: false, testMode: () => true, armed: () => true,
    credentials: () => ({ apiKey: 'FAKE', apiSecret: 'FAKE' }), transport: { async _fetchJson(_m, ep, opt) {
      if (ep.endsWith('positionRisk')) return [];
      if (ep.endsWith('userTrades')) {
        const p = (opt && opt.params) || {}; sorgular.push({ ...p });
        if (p.orderId) { if (girisSorgusuHata) throw new Error('ag'); return String(p.orderId) === '777' ? [giris] : []; }
        return [giris, cikis].filter(t => t.time >= Number(p.startTime));
      }
      if (ep.endsWith('algoOrder')) return { algoId: 1, algoStatus: 'FINISHED', actualOrderId: 12 };
      return [];
    }, async cancelAlgoOrder() { return { ok: true }; } } });
  sp._test.lots.set('sp-r291', { id: 'sp-r291', sym: 'SOLUSDT', side: 'LONG', setup: 'JEV_COMMANDER_15M', mode: 'TEST', status: 'OPEN', openedAt, entryOrderId,
    entryPrice: 100, curPx: 101, curPct: .01, bestPct: 0, worstPct: 0, slPct: .02, qty: 1, origQty: 1, marginQuote: 10, leverage: 10,
    stopPx: 98, initialStopPx: 98, stopAlgoId: 1, stopMoves: 0, stopPhase: 'KORUMA', tickSize: .01, lotStep: .1 });
  return { sp, sorgular };
}

test('R291 giriş dolumu açılıştan 5 sn önce: giriş komisyonu artık sayılır (eskiden yalnız çıkış 0,0505 $)', async () => {
  const { sp, sorgular } = kur({ girisZamaniFark: -5000 });
  await sp.manageTick();
  const t = sp.status().recentTrades[0];
  assert.equal(t.fillsVerified, true);
  assert.ok(Math.abs(t.feeUsd - 0.1005) < 1e-9, 'komisyon giriş + çıkış olmalı: ' + t.feeUsd);
  assert.ok(Math.abs(t.netUsd - (1 - 0.1005)) < 1e-9, 'net = brüt − iki taraf komisyonu: ' + t.netUsd);
  assert.ok(sorgular.some(q => q.orderId === '777'), 'giriş emri kimliğiyle sorgulanmalı');
});

test('R291 giriş dolumu zaten zaman aralığındaysa iki kez sayılmaz', async () => {
  const { sp } = kur({ girisZamaniFark: 500 });
  await sp.manageTick();
  const t = sp.status().recentTrades[0];
  assert.ok(Math.abs(t.feeUsd - 0.1005) < 1e-9, 'aynı dolum tek sayılır: ' + t.feeUsd);
});

test('R291 giriş sorgusu hata verirse kapanış eskisi gibi tamamlanır (yalnız çıkış komisyonu), engellemez', async () => {
  const { sp } = kur({ girisZamaniFark: -5000, girisSorgusuHata: true });
  await sp.manageTick();
  const t = sp.status().recentTrades[0];
  assert.ok(Math.abs(t.feeUsd - 0.0505) < 1e-9, t.feeUsd);
  assert.equal(t.why, 'STOP');
});

test('R291 giriş emri kimliği yoksa ek sorgu yapılmaz', async () => {
  const { sp, sorgular } = kur({ girisZamaniFark: -5000, entryOrderId: null });
  await sp.manageTick();
  assert.equal(sorgular.filter(q => q.orderId).length, 0);
  assert.ok(Math.abs(sp.status().recentTrades[0].feeUsd - 0.0505) < 1e-9);
});
