'use strict';
// R2544.216 KÂR TAKİBİ + JEV ÇIKIŞ YÖNETİMİ (kullanıcı 01.12: "60 saniye pozda kal demedim; kısa zaman diliminde al-sat;
// kârlı işlem iyi ise JEV'e ve verilere göre kâr takibi yapılabilir; JEV çık diyene kadar tutulur; Bulgu emilim tersi 60 sn için de yap").
const test = require('node:test'), assert = require('node:assert'), fs = require('fs'), os = require('os'), path = require('path');
const A = require('../anlik-hat'), { createAnlikExecutor, KAR_TAKIP, buildAnlikLesson } = require('../anlik-yurutucu');
const { createJevClient, prepareDecisionRequest } = require('../jev-decision');
const top3Lib = require('../top3-hunter');
const read = f => fs.readFileSync(path.join(__dirname, '..', f), 'utf8');

function fakeTx(box) {
  const calls = [], pos = {}, trades = []; let aid = 500; const st = { px: 100, failNextStop: false };
  const fl = s => ({ symbol: s, filters: [{ filterType: 'LOT_SIZE', stepSize: '0.1', minQty: '0.1', maxQty: '1000000' }, { filterType: 'PRICE_FILTER', tickSize: '0.01' }, { filterType: 'MIN_NOTIONAL', notional: '5' }] });
  return {
    calls, pos, trades, st,
    async _fetchJson(m, ep, o = {}) {
      const P = o.params || {}; calls.push([m, ep, { ...P }]);
      if (ep === '/fapi/v1/exchangeInfo') return { symbols: ['XUSDT', 'YUSDT'].map(fl) };
      if (ep === '/fapi/v1/positionSide/dual') return { dualSidePosition: false };
      if (ep === '/fapi/v1/leverage') return { leverage: Number(P.leverage) };
      if (m === 'POST' && ep === '/fapi/v1/order') {
        const q = Number(P.quantity), buy = P.side === 'BUY';
        if (P.reduceOnly === 'true') {
          const p = pos[P.symbol]; if (!p) throw Object.assign(new Error('ReduceOnly rejected'), { body: { code: -2022 } });
          const real = (st.px - p.entry) * p.amt; delete pos[P.symbol];
          trades.push({ symbol: P.symbol, side: P.side, qty: String(q), price: String(st.px), realizedPnl: String(real), commission: String(q * st.px * 0.0005), time: box.now });
          return { orderId: 2, executedQty: String(q), avgPrice: String(st.px) };
        }
        pos[P.symbol] = { amt: buy ? q : -q, entry: st.px };
        trades.push({ symbol: P.symbol, side: P.side, qty: String(q), price: String(st.px), realizedPnl: '0', commission: String(q * st.px * 0.0005), time: box.now });
        return { orderId: 1, executedQty: String(q), avgPrice: String(st.px) };
      }
      if (ep === '/fapi/v1/userTrades') return trades.filter(t => t.symbol === P.symbol);
      if (ep === '/fapi/v3/positionRisk') return Object.entries(pos).map(([s, p]) => ({ symbol: s, positionSide: 'BOTH', positionAmt: String(p.amt) }));
      throw new Error('unexpected ' + m + ' ' + ep);
    },
    async placeRunnerStop(a) {
      calls.push(['STOP', a.symbol, a.triggerPrice, a.clientAlgoId]);
      if (st.failNextStop) { st.failNextStop = false; return { ok: false, reason: 'BINANCE_HTTP_400' }; }
      return { ok: true, algoId: aid++ };
    },
    async placeTakeProfit(a) { calls.push(['TP', a.symbol, a.triggerPrice]); return { ok: true, algoId: aid++ }; },
    async cancelAlgoOrder(a) { calls.push(['CANCEL', a.algoId]); return { ok: true }; }
  };
}

function makeExec(gate = 'BULGU') {
  const box = { now: Date.UTC(2026, 11, 1, 18), armed: true, test: true, exec: { test: true, live: false, gate, marginQuote: 15, maxPositions: 5, leverage: 10, maxLeverage: 25 } };
  const tx = fakeTx(box), events = [], lessons = [];
  const ex = createAnlikExecutor({
    transport: tx, credentials: () => ({ apiKey: 'uydurma', apiSecret: 'uydurma' }), credentialsReady: c => !!c,
    armed: () => box.armed, testMode: () => box.test, readExec: () => box.exec, clock: () => box.now, autoTimers: false,
    journal: (k, s, p) => events.push({ k, s, p }), onLesson: rec => lessons.push(buildAnlikLesson(rec, top3Lib.buildLesson))
  });
  return { ex, tx, box, events, lessons };
}

test('R2544.216 profitManage=true: yalnız koruyucu stop konur (sabit TP tavanı yok); 60 sn geçince zorla kapanmaz', async () => {
  const { ex, tx, box } = makeExec('BULGU');
  const r = await ex.open({ sym: 'XUSDT', side: 'SHORT', variant: 'EMILIM_L|TERS|OYN1|H2|60s|HEMEN', gate: 'BULGU', tpPct: 0.01, slPct: 0.005, maxMs: 60000, px: 100, profitManage: true });
  assert.equal(r.ok, true);
  assert.equal(tx.calls.filter(c => c[0] === 'STOP').length, 1, 'koruyucu stop kondu');
  assert.equal(tx.calls.filter(c => c[0] === 'TP').length, 0, 'sabit TP tavanı yok');
  box.now += 180000; await ex.manage();
  assert.equal(ex.status().open.length, 1, '60 sn (ve 3 dk) doldu ama zorla kapatılmadı');
  assert.equal(ex.status().open[0].profitManage, true);
  assert.equal(ex.status().open[0].maxSec, null);
  assert.equal(ex.status().open[0].target, null, 'sabit hedef tavanı yok');
});

test('R2544.216 kâr takibi (SHORT + LONG): başa baş → iz süren stop taşınır; önce yeni stop konur, sonra eski silinir; hata olursa eski stop kalır; stop asla genişlemez', async () => {
  // SHORT: entry 100, slPct 0.005 (0.5%) -> initial stop 100.50
  const { ex, tx, box, events } = makeExec('BULGU');
  const r = await ex.open({ sym: 'XUSDT', side: 'SHORT', variant: 'EMILIM_L|TERS|OYN1|H2|60s|HEMEN', gate: 'BULGU', tpPct: 0.01, slPct: 0.005, maxMs: 60000, px: 100, profitManage: true });
  assert.equal(r.ok, true);
  const firstAlgo = ex._test.lots.get(r.id).stopAlgoId;

  // +0.35% profit (0.7R >= 0.6R and >= 0.25%): breakeven move to 100*(1-0.0012)=99.88
  ex.onPrice('XUSDT', 99.64, 99.65, box.now);
  box.now += 3000; await ex.manage();
  let lot = ex._test.lots.get(r.id);
  assert.equal(lot.stopPhase, 'BASABAS');
  assert.equal(lot.stopPx, 99.88);
  assert.equal(lot.stopMoves, 1);
  // Yeni stop eski iptalden ÖNCE kondu
  const iStop2 = tx.calls.findIndex((c, i) => c[0] === 'STOP' && i > 0);
  const iCancel1 = tx.calls.findIndex(c => c[0] === 'CANCEL' && c[1] === firstAlgo);
  assert.ok(iStop2 > 0 && iCancel1 > iStop2, 'önce yeni stop, sonra eski iptal');
  assert.ok(events.some(e => e.k === 'ANLIK_STOP_TASINDI' && e.p.phase === 'BASABAS'));

  // Yeni stop başarısız olursa eski stop SİLİNMEZ!
  const prevAlgo = lot.stopAlgoId, prevPx = lot.stopPx, prevCancels = tx.calls.filter(c => c[0] === 'CANCEL').length;
  ex.onPrice('XUSDT', 99.19, 99.20, box.now); // +0.8% = 1.6R -> trailing want 99.45
  tx.st.failNextStop = true;
  box.now += 3000; await ex.manage();
  assert.equal(lot.stopAlgoId, prevAlgo, 'stop başarısız: eski algoId korundu');
  assert.equal(lot.stopPx, prevPx, 'stop fiyatı değişmedi');
  assert.equal(tx.calls.filter(c => c[0] === 'CANCEL').length, prevCancels, 'eski stop iptal edilmedi');

  // Başarılı olunca IZ_SUREN'e geçer (1.6R: best 0.8% - 0.5*0.5% = 0.55% -> 99.45)
  box.now += 3000; await ex.manage();
  assert.equal(lot.stopPhase, 'IZ_SUREN');
  assert.equal(lot.stopPx, 99.45);

  // Fiyat geri çekilse de stop ASLA genişlemez (99.45 üstüne çıkmaz); moveStop doğrudan genişletmeyi reddeder
  ex.onPrice('XUSDT', 99.55, 99.56, box.now);
  box.now += 3000; await ex.manage();
  assert.equal(lot.stopPx, 99.45, 'stop asla genişlemez');
  assert.equal((await ex._test.moveStop(lot, 99.90, 'KORUMA', 'TEST')).reason, 'STOP_NOT_TIGHTER', 'moveStop genişletmeyi reddeder');

  // LONG simetrisi: entry 100, slPct 0.005 -> initial stop 99.50; +1.1% (2.2R >= 2R -> gap 0.35R = 0.175% -> lvl +0.925% -> 100.92)
  const r2 = await ex.open({ sym: 'YUSDT', side: 'LONG', variant: 'V', gate: 'BULGU', tpPct: 0.01, slPct: 0.005, maxMs: 60000, px: 100, profitManage: true });
  ex.onPrice('YUSDT', 101.10, 101.11, box.now);
  box.now += 3000; await ex.manage();
  const lot2 = ex._test.lots.get(r2.id);
  assert.equal(lot2.stopPhase, 'IZ_SUREN');
  assert.equal(lot2.stopPx, 100.92);
});

test('R2544.216 JEV kararları: HOLD tutar, TIGHTEN stopu hemen sıkılaştırır, EXIT_NOW anında piyasa emriyle kapatır (JEV_CIK + ders)', async () => {
  const { ex, tx, box, events, lessons } = makeExec('JEV_DUAYEN');
  const r = await ex.open({ sym: 'XUSDT', side: 'LONG', variant: 'V', gate: 'JEV_DUAYEN', tpPct: 0.01, slPct: 0.005, maxMs: 60000, px: 100, profitManage: true });
  ex.onPrice('XUSDT', 100.40, 100.41, box.now); // +0.4%

  const h = await ex.applyJevAction(r.id, 'HOLD', { now: box.now });
  assert.equal(h.ok, true); assert.equal(ex.status().open[0].lastJev.action, 'HOLD');

  const tg = await ex.applyJevAction(r.id, 'TIGHTEN', { now: box.now + 1000 });
  assert.equal(tg.ok, true);
  // curPct 0.4% - 0.25*0.5% = 0.275% -> 100.27 (tighter than initial 99.50)
  assert.equal(ex._test.lots.get(r.id).stopPx, 100.27);
  assert.ok(events.some(e => e.k === 'ANLIK_JEV_CIKIS' && e.p.action === 'TIGHTEN'));

  tx.st.px = 100.45;
  const exRes = await ex.applyJevAction(r.id, 'EXIT_NOW', { now: box.now + 2000 });
  assert.equal(exRes.ok, true);
  assert.equal(exRes.why, 'JEV_CIK');
  assert.equal(ex.status().open.length, 0);
  assert.equal(lessons[0].exitType, 'TOP3_JEV_EXIT');
  assert.ok(events.some(e => e.k === 'ANLIK_JEV_CIKIS' && e.p.action === 'EXIT_NOW'));
});

test('R2544.216 borsada taşınan kâr stopu çalışınca çıkış KAR_STOPU ve ders TOP3_TRAILING_STOP yazılır', async () => {
  const { ex, tx, box, lessons } = makeExec('BULGU');
  const r = await ex.open({ sym: 'XUSDT', side: 'LONG', variant: 'V', gate: 'BULGU', tpPct: 0.01, slPct: 0.005, maxMs: 60000, px: 100, profitManage: true });
  ex.onPrice('XUSDT', 100.60, 100.61, box.now);
  box.now += 3000; await ex.manage(); // IZ_SUREN moved stop above entry
  delete tx.pos.XUSDT;
  tx.trades.push({ symbol: 'XUSDT', side: 'SELL', qty: '1.5', price: '100.35', realizedPnl: '0.525', commission: '0.075', time: box.now + 1000 });
  box.now += 3500; await ex.manage();
  assert.equal(ex.status().open.length, 0);
  assert.equal(lessons[0].why, 'KAR_STOPU');
  assert.equal(lessons[0].exitType, 'TOP3_TRAILING_STOP');
});

test('R2544.216 JEV duayen açık pozisyon soruları (pos_1..5): HOLD / TIGHTEN / EXIT_NOW; 10 coin + 5 açık lot paketi 48 kB altında', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'jev216-')); fs.mkdirSync(path.join(root, 'config')); fs.writeFileSync(path.join(root, 'config', 'jev.json'), JSON.stringify({ enabled: true }));
  const seen = {};
  const client = createJevClient({
    root, apiKey: 'sk-or-v1-' + 'x'.repeat(40),
    fetchImpl: async (u, o) => {
      seen.body = JSON.parse(o.body);
      return { ok: true, status: 200, text: async () => JSON.stringify({ answers: { coin_1: { choice: 'NONE' }, pos_1: { choice: 'EXIT_NOW' }, pos_2: { choice: 'TIGHTEN' }, pos_3: { choice: 'HOLD' } } }) };
    }
  });
  const coins = Array.from({ length: 10 }, (_, i) => ({ s: 'C' + (i + 1) + 'USDT', px: 1.5, spreadBps: 2, chgPct: { s10: 0.1, s60: 0.2, m5: 1 }, flowUsd: { buy10s: 5000, sell10s: 4000, buy60s: 20000, sell60s: 15000 } }));
  const openPositions = Array.from({ length: 5 }, (_, i) => ({ id: 'an' + i, sym: 'C' + (i + 1) + 'USDT', side: 'SHORT', gate: 'BULGU', ageSec: 75, entry: 1.5, curPx: 1.48, stopPx: 1.49, stopPhase: 'BASABAS', pnlPct: 1.33, bestPct: 1.5, facts: coins[i] }));
  const r = await client.sovereignAnlikDuayen({ coins, menu: [], planSec: 90, karne: { yourPlans: { n: 5 } }, openPositions });
  assert.equal(r.ok, true);
  assert.ok(seen.body.questions.pos_1 && seen.body.questions.pos_5, '5 açık pozisyon sorusu eklendi');
  assert.deepEqual(Object.keys(seen.body.questions.pos_1.criteria), ['HOLD', 'TIGHTEN', 'EXIT_NOW']);
  assert.deepEqual(r.posActions, [
    { id: 'an0', sym: 'C1USDT', side: 'SHORT', action: 'EXIT_NOW' },
    { id: 'an1', sym: 'C2USDT', side: 'SHORT', action: 'TIGHTEN' },
    { id: 'an2', sym: 'C3USDT', side: 'SHORT', action: 'HOLD' }
  ]);
  const pr = prepareDecisionRequest(seen.body);
  assert.equal(pr.ok, true);
  assert.ok(Buffer.byteLength(pr.serialized) < 48000, 'boyut ' + Buffer.byteLength(pr.serialized));
});

test('R2544.216 uçtan uca hat: Bulgu emilim tersi 60 sn profitManage=true ile açılır, onBook anlık fiyat aktarır, JEV EXIT_NOW anında kapatır', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'hat216-')); fs.mkdirSync(path.join(root, 'config'));
  fs.writeFileSync(path.join(root, 'config', 'anlik.json'), JSON.stringify({ warmSec: 0, cooldownSec: 5, exec: { test: true, live: false, gate: 'BULGU' } }));
  const { ex, tx, box } = makeExec('BULGU');
  let sawOpen = null;
  const l = A.createAnlikLane({
    root, clock: () => box.now, WebSocketImpl: null, fetchImpl: null, autoTimers: false, dataDir: root, executor: ex,
    jevDuayen: async a => {
      sawOpen = a.openPositions;
      return { ok: true, plans: { XUSDT: { choice: 'NONE' } }, perms: { XUSDT: { long: false, short: false, choice: 'NONE' } },
        posActions: (a.openPositions || []).map(p => ({ id: p.id, sym: p.sym, side: p.side, action: 'EXIT_NOW' })) };
    }
  });
  const t = l._test; t.setTop(['XUSDT']);
  // Bulgu (EMILIM_L|TERS|OYN1|H2|60s|HEMEN) tetiklenir
  for (let i = 0; i < 12; i++) { box.now += 500; t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now); }
  for (let i = 0; i < 4; i++) { box.now += 1000; t.onAgg({ s: 'XUSDT', p: '100.005', q: '50', m: true }, box.now); }
  box.now += 500; t.onAgg({ s: 'XUSDT', p: '100.005', q: '50', m: false }, box.now);
  t.onBook({ s: 'XUSDT', b: '100', a: '100.01', B: '50', A: '50' }, box.now);
  t.tick(box.now);
  await new Promise(r => setImmediate(r)); await new Promise(r => setImmediate(r));
  assert.equal(ex.status().open.length, 1, 'Bulgu işlemi profitManage ile açıldı');
  assert.equal(ex.status().open[0].profitManage, true);
  // 60 sn geçse de kapanmaz; onBook kârı günceller
  box.now += 75000;
  t.onBook({ s: 'XUSDT', b: '99.50', a: '99.51', B: '50', A: '50' }, box.now);
  await ex.manage();
  assert.equal(ex.status().open.length, 1, '75 sn geçti ama kârda/JEV yönetiminde açık kaldı');
  assert.ok(ex.status().open[0].pnlPct > 0.4, 'onBook canlı kârı yürütücüye taşıdı');
  // JEV turu açık lotu facts ile görür ve EXIT_NOW ile anında kapatır
  tx.st.px = 99.51;
  await t.jevRound();
  assert.equal(sawOpen.length, 1);
  assert.equal(sawOpen[0].sym, 'XUSDT');
  assert.ok(sawOpen[0].facts && sawOpen[0].facts.px > 0, 'canlı piyasa verisi JEV\'e gitti');
  assert.equal(ex.status().open.length, 0, 'JEV EXIT_NOW anında kapattı');
  assert.equal(ex.status().recent[0].why, 'JEV_CIK');
});

test('R2544.216 Office ve etiketler: JEV_CIK, KAR_STOPU, kâr takibi görünümü ve olay etiketleri', () => {
  const html = read('office-dashboard/public/office.html');
  const osrv = read('office-dashboard/office-server.js');
  for (const x of ["JEV_CIK:'JEV çık dedi'", "KAR_STOPU:'kâr stopu'", "ANLIK_STOP_TASINDI:['g','ANLIK kâr takibi: stop taşındı']", "ANLIK_JEV_CIKIS:['g','ANLIK: JEV açık pozisyon kararı']", 'zorunlu 60 sn kesme yok'])
    assert.ok(html.includes(x), x);
  for (const x of ["case 'ANLIK_STOP_TASINDI':", "case 'ANLIK_JEV_CIKIS':"])
    assert.ok(osrv.includes(x), x);
  assert.ok(KAR_TAKIP.beFeeBuf > 0.001, 'başa baş ücret payı komisyonu (%0,1) aşar');
});
