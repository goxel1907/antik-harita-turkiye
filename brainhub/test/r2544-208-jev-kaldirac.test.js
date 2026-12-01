'use strict';
// R2544.208 (kullanıcı 01.12): "min 10x max 25x; kaldıraca JEV karar verecek". Tasfiye her zaman stoptan sonra (sabit kural 2).
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const A = require('../anlik-hat'), { createAnlikExecutor, safeLeverage } = require('../anlik-yurutucu'), { createJevClient } = require('../jev-decision.js');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

test('R2544.208 güvenli kaldıraç: JEV\'in seçimi 10-25x; stop tasfiyeye yakınsa düşer; 10x\'te de yakınsa işlem yok', () => {
  assert.equal(safeLeverage(25, 0.004, 25), 25); assert.equal(safeLeverage(25, 0.02, 25), 25, 'ANLIK stopu en çok %2: 25x güvenli');
  assert.equal(safeLeverage(25, 0.05, 25), 15); assert.equal(safeLeverage(25, 0.08, 25), 10); assert.equal(safeLeverage(25, 0.09, 25), null);
  assert.equal(safeLeverage(30, 0.004, 25), 25, 'tavan 25x'); assert.equal(safeLeverage(5, 0.004, 25), 10, 'taban 10x'); assert.equal(safeLeverage(25, 0.004, 20), 20, 'kullanıcının tavanı');
});

test('R2544.208 ayar: varsayılan 10x, JEV en çok 25x; 10-25 dışı kabul edilmez', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'lev208-')); assert.equal(A.readConfig(root).exec.maxLeverage, 25); assert.equal(A.readConfig(root).exec.leverage, 10);
  A.writeConfig(root, { exec: { leverage: 25, maxLeverage: 20 } }); assert.equal(A.readConfig(root).exec.leverage, 25); assert.equal(A.readConfig(root).exec.maxLeverage, 20);
  const srv = read('server.js'); assert.match(srv, /Number\(ex\.leverage\)<=25\)\)bad\.push\('kaldıraç 10-25x'\)/); assert.match(srv, /bad\.push\('en çok kaldıraç 10-25x'\)/);
});

test('R2544.208 JEV her coin için planla birlikte kaldıracı seçer; "girme" için kaldıraç yok', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jev208-')); fs.mkdirSync(path.join(root, 'config')); fs.writeFileSync(path.join(root, 'config', 'jev.json'), JSON.stringify({ enabled: true }));
  let body; const c = createJevClient({ root, apiKey: 'sk-or-v1-' + 'x'.repeat(40), fetchImpl: async (u, o) => { body = JSON.parse(o.body); return { ok: true, status: 200, text: async () => JSON.stringify({ answers: {
    coin_1: { choice: 'LONG_NOW_60S' }, lev_1: { choice: 'LEV_25' }, coin_2: { choice: 'P1' }, lev_2: { choice: 'LEV_15' }, coin_3: { choice: 'NONE' }, lev_3: { choice: 'LEV_20' }, coin_4: { choice: 'SHORT_NOW_300S' }, lev_4: { choice: 'LEV_99' }, ask_committee: { choice: 'NONE' } } }) }; } });
  const coins = [1, 2, 3, 4].map(i => ({ s: 'C' + i + 'USDT', px: 1 })), menu = [{ key: 'P1', id: 'IGNE_L|ASIL|OYN2|H1|300s|HEMEN', side: 'LONG', method: 'IGNE_L', holdSec: 300 }];
  const r = await c.sovereignAnlikDuayen({ coins, menu, planSec: 90 });
  assert.deepEqual(Object.keys(body.questions.lev_1.criteria), ['LEV_10', 'LEV_12', 'LEV_15', 'LEV_20', 'LEV_25']); assert.match(body.state.description, /and its leverage 10x-25x in lev_N/);
  assert.equal(r.plans.C1USDT.leverage, 25); assert.equal(r.plans.C2USDT.leverage, 15); assert.equal(r.plans.C3USDT.leverage, undefined, 'girme: kaldıraç yok'); assert.equal(r.plans.C4USDT.leverage, null, 'geçersiz seçim: varsayılana kalır');
});

function fakeTx(box, levOk) {
  const calls = [];
  const fl = s => ({ symbol: s, filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1', maxQty: '1000000' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] });
  return { calls, async _fetchJson(m, ep, o = {}) { const P = o.params || {}; calls.push([m, ep, { ...P }]);
      if (ep === '/fapi/v1/exchangeInfo') return { symbols: ['XUSDT'].map(fl) }; if (ep === '/fapi/v1/positionSide/dual') return { dualSidePosition: false };
      if (ep === '/fapi/v1/leverage') { const l = Number(P.leverage); if (!levOk.includes(l)) throw new Error('Leverage not valid'); return { leverage: l }; }
      if (ep === '/fapi/v1/order') return { orderId: 1, executedQty: P.quantity, avgPrice: '100' }; throw new Error('?' + ep); },
    placeRunnerStop: async () => ({ ok: true, algoId: 1 }), placeTakeProfit: async () => ({ ok: true, algoId: 2 }), cancelAlgoOrder: async () => ({ ok: true }) };
}
const execWith = (levOk, exec = {}) => { const box = { now: 1e12 }, tx = fakeTx(box, levOk), ev = [];
  const ex = createAnlikExecutor({ transport: tx, credentials: () => ({ apiKey: 'uydurma', apiSecret: 'uydurma' }), armed: () => true, testMode: () => true, clock: () => box.now, autoTimers: false,
    readExec: () => ({ test: true, gate: 'JEV_DUAYEN', marginQuote: 15, maxPositions: 5, leverage: 10, maxLeverage: 25, ...exec }), journal: (k, s, p) => ev.push({ k, p }) }); return { ex, tx, ev }; };
const args = o => ({ sym: 'XUSDT', side: 'LONG', variant: 'JEV_SIMDI_L|60s', gate: 'JEV_DUAYEN', tpPct: 0.006, slPct: 0.006, maxMs: 60000, px: 100, ...o });

test('R2544.208 yürütücü: JEV\'in kaldıracıyla lot = marj × kaldıraç; coin izin vermezse 20/15/12/10 sırayla; kaydında kim seçti', async () => {
  let { ex, tx, ev } = execWith([10, 12, 15, 20, 25]); assert.equal((await ex.open(args({ leverage: 25 }))).ok, true);
  assert.equal(tx.calls.find(c => c[1] === '/fapi/v1/order')[2].quantity, '3.7', '15 $ × 25x / 100 = 3,75 → 3,7');
  const o = ev.find(e => e.k === 'ANLIK_GERCEK_ACILDI').p; assert.equal(o.leverage, 25); assert.equal(o.leverageBy, 'JEV');
  ({ ex, tx, ev } = execWith([10, 12, 15, 20])); await ex.open(args({ leverage: 25 })); assert.deepEqual(tx.calls.filter(c => c[1] === '/fapi/v1/leverage').map(c => c[2].leverage), ['25', '20'], 'coin tavanı 20x');
  assert.equal(ex.status().open[0].leverage, 20);
  ({ ex, ev } = execWith([10, 12, 15, 20, 25])); await ex.open(args({})); assert.equal(ev.find(e => e.k === 'ANLIK_GERCEK_ACILDI').p.leverageBy, 'AYAR', 'JEV seçmezse varsayılan');
  ({ ex } = execWith([10, 25], { maxLeverage: 20 })); await ex.open(args({ leverage: 25 })); assert.equal(ex.status().open[0].leverage, 10, 'kullanıcının tavanı 20: 25 istenmez, 20 coin izinsiz -> 10');
  ({ ex, tx } = execWith([10, 25])); assert.equal((await ex.open(args({ leverage: 25, slPct: 0.09, tpPct: 0.09 }))).reason, 'ANLIK_STOP_TASFIYEYE_YAKIN'); assert.equal(tx.calls.filter(c => c[1] === '/fapi/v1/order').length, 0);
});

test('R2544.208 hat: JEV\'in "şimdi gir" planındaki kaldıraç yürütücüye ve sanal cüzdana gider', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hat208-')); fs.mkdirSync(path.join(root, 'config')); fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5 }));
  const box = { now: Date.UTC(2026, 11, 1, 12) }, opens = [];
  const executor = { open: async a => { opens.push(a); return { ok: true }; }, warm: async () => {}, hasOpen: () => false, status: () => ({ enabled: {}, open: [], recent: [], stats: {}, skips: {} }) };
  const l = A.createAnlikLane({ root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, executor, dataDir: root,
    jevDuayen: async () => ({ ok: true, plans: { XUSDT: { choice: 'LONG_NOW_60S', kind: 'SIMDI', side: 'LONG', id: 'JEV_SIMDI_L|60s', leverage: 20 } }, perms: { XUSDT: { long: true, short: false } } }) });
  const t = l._test; t.setTop(['XUSDT']); for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); }
  await t.jevRound(); assert.equal(opens[0].leverage, 20); assert.equal(opens[0].gate, 'JEV_DUAYEN');
  const w = Object.values(t.wallets.DUAYEN.open)[0]; assert.equal(w.leverage, 20); assert.equal(w.notional, 300, '15 $ × 20x');
  assert.equal(l.status().duayen.plans[0].leverage, 20);
});

test('R2544.208 Office ve kurallar: varsayılan + JEV en çok kaldıraç kutuları (25x), planda kaldıraç, CANLI onayında 25x riski', () => {
  const html = read('office-dashboard/public/office.html');
  for (const x of ['id="anExMaxLev"', 'max="25"', "JEV en çok", "${p.leverage?' • <b>'+p.leverage+'x</b>':''}", '%2 stop marjın yarısı']) assert.ok(html.includes(x), x);
});
